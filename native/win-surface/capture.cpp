// CampusDesk. Windows Graphics Capture -> bounded D3D11 texture pool.
// Only the signed-session owner in Electron main loads this add-on. A monitor
// cannot be selected by the viewer. The optional test HWND must be ours.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define BUILDING_NODE_EXTENSION
#define NAPI_VERSION 8
#include <windows.h>
#include <delayimp.h>
#include <node_api.h>
#include <d3d11_4.h>
#include <dxgi1_2.h>
#include <winrt/base.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <windows.graphics.capture.interop.h>
#include <array>
#include <atomic>
#include <memory>
#include <mutex>
#include <thread>
#include <stdexcept>

// The stable Node-API symbols belong to the current Electron executable.
static FARPROC WINAPI nodeModule(unsigned event, PDelayLoadInfo info) {
    if (event == dliNotePreLoadLibrary && !_stricmp(info->szDll,"node.exe"))
        return reinterpret_cast<FARPROC>(GetModuleHandleW(nullptr));
    return nullptr;
}
extern "C" const PfnDliHook __pfnDliNotifyHook2 = nodeModule;

namespace {
using namespace winrt;
using namespace winrt::Windows::Graphics::Capture;
using namespace winrt::Windows::Graphics::DirectX;
using namespace winrt::Windows::Graphics::DirectX::Direct3D11;
constexpr int poolSize = 6;

// The encoder ultimately needs 4:2:0. Convert directly into a shared
// surface when the GPU can do it. Keep BGRA for unsupported adapters and
// odd-sized displays. The monitor itself is never reconfigured.
struct Converter {
    com_ptr<ID3D11VideoDevice> video;
    com_ptr<ID3D11VideoContext1> pipe;
    com_ptr<ID3D11VideoProcessorEnumerator> caps;
    com_ptr<ID3D11VideoProcessor> processor;
    void init(const com_ptr<ID3D11Device>& dev,const com_ptr<ID3D11DeviceContext>& context,UINT w,UINT h){
        if ((w&1)||(h&1))throw hresult_error(E_NOTIMPL);
        video=dev.as<ID3D11VideoDevice>();
        pipe=context.as<ID3D11VideoContext1>();
        D3D11_VIDEO_PROCESSOR_CONTENT_DESC descriptor{};
        descriptor.InputFrameFormat=D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
        descriptor.InputFrameRate=descriptor.OutputFrameRate={60,1};
        descriptor.InputWidth=descriptor.OutputWidth=w;
        descriptor.InputHeight=descriptor.OutputHeight=h;
        descriptor.Usage=D3D11_VIDEO_USAGE_PLAYBACK_NORMAL;
        check_hresult(video->CreateVideoProcessorEnumerator(&descriptor,caps.put()));
        BOOL allowed=FALSE;
        check_hresult(caps.as<ID3D11VideoProcessorEnumerator1>()->CheckVideoProcessorFormatConversion(
            DXGI_FORMAT_B8G8R8A8_UNORM,DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709,
            DXGI_FORMAT_NV12,DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709,&allowed));
        if(!allowed)throw hresult_error(E_NOTIMPL);
        check_hresult(video->CreateVideoProcessor(caps.get(),0,processor.put()));
        pipe->VideoProcessorSetStreamFrameFormat(processor.get(),0,D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
        pipe->VideoProcessorSetStreamAutoProcessingMode(processor.get(),0,FALSE);
        pipe->VideoProcessorSetStreamColorSpace1(processor.get(),0,DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
        pipe->VideoProcessorSetOutputColorSpace1(processor.get(),DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709);
    }
    void convert(ID3D11Texture2D* from,ID3D11Texture2D* to){
        D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC inDesc{};
        inDesc.ViewDimension=D3D11_VPIV_DIMENSION_TEXTURE2D;
        com_ptr<ID3D11VideoProcessorInputView> in;
        check_hresult(video->CreateVideoProcessorInputView(from,caps.get(),&inDesc,in.put()));
        D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC outDesc{};
        outDesc.ViewDimension=D3D11_VPOV_DIMENSION_TEXTURE2D;
        com_ptr<ID3D11VideoProcessorOutputView> out;
        check_hresult(video->CreateVideoProcessorOutputView(to,caps.get(),&outDesc,out.put()));
        com_ptr<IDXGIKeyedMutex> guard;
        check_hresult(to->QueryInterface(IID_PPV_ARGS(guard.put())));
        if(guard->AcquireSync(0,100)!=S_OK)throw hresult_error(DXGI_ERROR_WAIT_TIMEOUT);
        D3D11_VIDEO_PROCESSOR_STREAM blit{};
        blit.Enable=TRUE;blit.pInputSurface=in.get();
        const auto hr=pipe->VideoProcessorBlt(processor.get(),out.get(),0,1,&blit);
        check_hresult(guard->ReleaseSync(0));
        check_hresult(hr);
    }
};
struct Surface {
    com_ptr<ID3D11Texture2D> texture;
    handle shared;
    bool held = false,nv12 = false;
};
struct Stream {
    std::array<Surface,poolSize> surfaces;
    std::mutex guard;
    int published = -1;
    int width = 0, height = 0;
    std::atomic<bool> ending = false, pointer = false, actualPointer = false;
    std::atomic<HRESULT> error = S_OK;
    std::thread worker;
    // One notification in flight; the JS side pops the latest frame only.
    napi_threadsafe_function output=nullptr;
    void notify() noexcept {
        if(output && napi_call_threadsafe_function(output,nullptr,napi_tsfn_nonblocking)==napi_closing){
            output=nullptr;ending=true;
        }
    }
    void stop() noexcept {
        ending.store(true);
        if (worker.joinable()) worker.join();
        // JS external finalization can be much later than disconnect. Free
        // every unreferenced texture now, and the rest as Electron releases it.
        std::lock_guard lock(guard);
        if (published>=0) surfaces[published].held=false;
        published=-1;
        for(auto& slot:surfaces) if(!slot.held){slot.texture=nullptr;slot.shared.close();}
    }
    ~Stream() { stop(); }

    void run(HWND fixture, unsigned vendor, unsigned deviceId) {
        winrt::init_apartment(apartment_type::multi_threaded);
        struct Apartment { ~Apartment(){winrt::uninit_apartment();} } apartment;
        if (!GraphicsCaptureSession::IsSupported()) throw hresult_error(E_NOTIMPL);
        auto factory=get_activation_factory<GraphicsCaptureItem,IGraphicsCaptureItemInterop>();
        GraphicsCaptureItem item{nullptr};
        if (fixture) {
            DWORD pid = 0;
            if (!GetWindowThreadProcessId(fixture,&pid) || pid!=GetCurrentProcessId())
                throw hresult_error(E_ACCESSDENIED);
            check_hresult(factory->CreateForWindow(fixture,guid_of<GraphicsCaptureItem>(),put_abi(item)));
        } else {
            auto display=MonitorFromPoint(POINT{0,0},MONITOR_DEFAULTTOPRIMARY);
            check_hresult(factory->CreateForMonitor(display,guid_of<GraphicsCaptureItem>(),put_abi(item)));
        }
        const auto size=item.Size();
        if (size.Width<2 || size.Height<2 || size.Width>8192 || size.Height>8192 ||
            static_cast<int64_t>(size.Width)*size.Height>16777216) throw hresult_error(E_INVALIDARG);
        width=size.Width; height=size.Height;

        // Use the adapter Chromium is actually rendering on, including
        // hybrid systems where the panel is wired to a different GPU.
        com_ptr<IDXGIAdapter1> adapter;
        if (vendor && deviceId) {
            com_ptr<IDXGIFactory1> dxgi;
            check_hresult(CreateDXGIFactory1(IID_PPV_ARGS(dxgi.put())));
            for (UINT i=0;i<32;i++) {
                com_ptr<IDXGIAdapter1> candidate;
                if (FAILED(dxgi->EnumAdapters1(i,candidate.put()))) break;
                DXGI_ADAPTER_DESC1 info{};
                if (SUCCEEDED(candidate->GetDesc1(&info)) && info.VendorId==vendor &&
                    info.DeviceId==deviceId && !(info.Flags & DXGI_ADAPTER_FLAG_SOFTWARE)) {
                    adapter=candidate;break;
                }
            }
        }
        com_ptr<ID3D11Device> device;
        com_ptr<ID3D11DeviceContext> context;
        check_hresult(D3D11CreateDevice(adapter.get(),adapter?D3D_DRIVER_TYPE_UNKNOWN:D3D_DRIVER_TYPE_HARDWARE,
            nullptr,D3D11_CREATE_DEVICE_BGRA_SUPPORT,nullptr,0,D3D11_SDK_VERSION,device.put(),nullptr,context.put()));
        device.as<ID3D11Multithread>()->SetMultithreadProtected(TRUE);
        com_ptr<IInspectable> bridge;
        check_hresult(CreateDirect3D11DeviceFromDXGIDevice(device.as<IDXGIDevice>().get(),bridge.put()));
        auto pool=Direct3D11CaptureFramePool::CreateFreeThreaded(bridge.as<IDirect3DDevice>(),
            DirectXPixelFormat::B8G8R8A8UIntNormalized,3,size);
        auto session=pool.CreateCaptureSession(item);
#if defined(NTDDI_WIN11_GE)
        // At 60 Hz the default WGC interval can miss frames arriving slightly
        // early. Keep some scheduling headroom, without requesting unbounded
        // capture on high-refresh displays. The sender still caps at 30/60.
        if (auto timing=session.try_as<IGraphicsCaptureSession5>()) {
            try { timing.MinUpdateInterval(winrt::Windows::Foundation::TimeSpan{125000}); } // 12.5 ms
            catch (const hresult_error&) {} // Optional: keep the OS cadence.
        }
#endif
        auto wake=std::make_shared<handle>(CreateEventW(nullptr,FALSE,FALSE,nullptr));
        if (!*wake) throw_last_error();
        auto closed=std::make_shared<std::atomic<bool>>(false);
        auto gone=item.Closed(auto_revoke,[closed,wake](auto&&,auto&&) noexcept {
            closed->store(true);SetEvent(wake->get());
        });
        auto arrived=pool.FrameArrived(auto_revoke,[wake](auto&&,auto&&) noexcept {SetEvent(wake->get());});
        auto cursor=[&](){
            const auto value=pointer.load();
            session.IsCursorCaptureEnabled(value);
            if (session.IsCursorCaptureEnabled()!=value) throw hresult_error(E_NOTIMPL);
            actualPointer.store(value);
            notify();
        };
        cursor();
        std::unique_ptr<Converter> video;
        try{
            video=std::make_unique<Converter>();
            video->init(device,context,static_cast<UINT>(width),static_cast<UINT>(height));
        }catch(const hresult_error&){video.reset();}
        auto dxgi=device.as<IDXGIDevice2>();
        handle complete(CreateEventW(nullptr,FALSE,FALSE,nullptr));
        if(!complete)throw_last_error();
        ULONGLONG blockedAt=0;
        if (ending) return;
        session.StartCapture();
        while (!ending) {
            if (closed->load()) throw hresult_error(RO_E_CLOSED);
            if (actualPointer.load()!=pointer.load()) cursor();
            WaitForSingleObject(wake->get(),40);
            if (ending) break;
            auto frame=pool.TryGetNextFrame();
            if (!frame) continue;
            for (int i=0;i<2;i++) {
                auto next=pool.TryGetNextFrame();
                if (!next) break;
                frame.Close();frame=std::move(next);
            }
            const auto content=frame.ContentSize();
            if (content.Width!=width || content.Height!=height) throw hresult_error(E_BOUNDS);
            int index=-1;
            {
                std::lock_guard lock(guard);
                for (int i=0;i<poolSize;i++) if (!surfaces[i].held) {
                    surfaces[i].held=true;index=i;break;
                }
            }
            if (index<0) {
                frame.Close();
                if (!blockedAt)blockedAt=GetTickCount64();
                else if(GetTickCount64()-blockedAt>4500)throw hresult_error(DXGI_ERROR_WAIT_TIMEOUT);
                continue;
            }
            blockedAt=0;
            auto& slot=surfaces[index];
            com_ptr<ID3D11Texture2D> source;
            auto iface=frame.Surface().as<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
            check_hresult(iface->GetInterface(IID_PPV_ARGS(source.put())));
            auto prepare=[&](bool useVideo){
                if(slot.texture&&slot.nv12==useVideo)return;
                slot.texture=nullptr;slot.shared.close();slot.nv12=useVideo;
                D3D11_TEXTURE2D_DESC desc{};
                desc.Width=static_cast<UINT>(width);desc.Height=static_cast<UINT>(height);
                desc.MipLevels=desc.ArraySize=desc.SampleDesc.Count=1;
                desc.Format=useVideo?DXGI_FORMAT_NV12:DXGI_FORMAT_B8G8R8A8_UNORM;
                desc.Usage=D3D11_USAGE_DEFAULT;
                desc.BindFlags=D3D11_BIND_SHADER_RESOURCE|D3D11_BIND_RENDER_TARGET;
                desc.MiscFlags=(useVideo?D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX:D3D11_RESOURCE_MISC_SHARED)|D3D11_RESOURCE_MISC_SHARED_NTHANDLE;
                check_hresult(device->CreateTexture2D(&desc,nullptr,slot.texture.put()));
                check_hresult(slot.texture.as<IDXGIResource1>()->CreateSharedHandle(nullptr,
                    DXGI_SHARED_RESOURCE_READ|DXGI_SHARED_RESOURCE_WRITE,nullptr,slot.shared.put()));
            };
            if(video){
                try{prepare(true);video->convert(source.get(),slot.texture.get());}
                catch(const hresult_error&){video.reset();}
            }
            if(!video){prepare(false);context->CopyResource(slot.texture.get(),source.get());}
            // BGRA textures have no keyed mutex. The GPU completion event
            // avoids rounding a sub-millisecond copy up to a whole timer tick.
            context->Flush();
            check_hresult(dxgi->EnqueueSetEvent(complete.get()));
            if(WaitForSingleObject(complete.get(),500)!=WAIT_OBJECT_0)throw hresult_error(DXGI_ERROR_DEVICE_HUNG);
            check_hresult(device->GetDeviceRemovedReason());
            frame.Close();
            {
                std::lock_guard lock(guard);
                if (published>=0) surfaces[published].held=false;
                published=index;
            }
            notify();
        }
        arrived.revoke();gone.revoke();
        session.Close();pool.Close();
    }
};

void checked(napi_status status){ if(status!=napi_ok)throw std::runtime_error("Invalid argument"); }
struct Call {
    napi_env env;
    napi_value args[5]{};
    size_t len = 5;
    Call(napi_env e,napi_callback_info info):env(e){
        checked(napi_get_cb_info(env,info,&len,args,nullptr,nullptr));
    }
    Stream* stream(){
        void* value=nullptr;
        checked(napi_get_value_external(env,args[0],&value));
        if (!value) throw std::runtime_error("Closed capture");
        return static_cast<Stream*>(value);
    }
    uint32_t integer(int i){
        uint32_t value=0;checked(napi_get_value_uint32(env,args[i],&value));return value;
    }
    bool flag(int i){
        bool value=false;checked(napi_get_value_bool(env,args[i],&value));return value;
    }
    napi_value empty(){napi_value v;checked(napi_get_undefined(env,&v));return v;}
};

template<napi_value (*fn)(Call&)> napi_value safe(napi_env env,napi_callback_info info){
    try {Call a(env,info);return fn(a);}
    catch(...){napi_throw_error(env,nullptr,"Windows capture unavailable");return nullptr;}
}
napi_value openStream(Call& a){
    if(a.len!=5) throw std::runtime_error("Invalid params");
    auto state=std::make_unique<Stream>();
    auto* s=state.get();
    s->pointer=a.flag(0);
    HWND hwnd= reinterpret_cast<HWND>(static_cast<uintptr_t>(a.integer(1)));
    auto vendor=a.integer(2), device=a.integer(3);
    napi_value name;
    checked(napi_create_string_utf8(a.env,"CampusDesk.Surfaces",NAPI_AUTO_LENGTH,&name));
    checked(napi_create_threadsafe_function(a.env,a.args[4],nullptr,name,1,1,nullptr,nullptr,nullptr,nullptr,&s->output));
    try{
        s->worker=std::thread([s,hwnd,vendor,device](){
            try{s->run(hwnd,vendor,device);}
            catch(const hresult_error& ex){s->error=ex.code().value;}
            catch(...){s->error=E_FAIL;}
            if(!s->ending)s->notify();
            if(s->output)napi_release_threadsafe_function(s->output,napi_tsfn_release);
        });
    }catch(...){napi_release_threadsafe_function(s->output,napi_tsfn_abort);throw;}
    napi_value result;
    checked(napi_create_external(a.env,s,[](napi_env,void* value,void*){delete static_cast<Stream*>(value);},nullptr,&result));
    state.release();
    return result;
}
napi_value poll(Call& a){
    auto* s=a.stream();
    if (FAILED(s->error.load())) {
        napi_value code;
        checked(napi_create_int32(a.env,s->error.load(),&code));return code;
    }
    int index;
    {
        std::lock_guard lock(s->guard);
        index=s->published;s->published=-1;
    }
    if(index<0)return a.empty();
    auto handleValue=s->surfaces[index].shared.get();
    napi_value result,handleBuffer,flag;
    checked(napi_create_object(a.env,&result));
    auto number=[&](const char* name,int value){
        napi_value n;checked(napi_create_int32(a.env,value,&n));
        checked(napi_set_named_property(a.env,result,name,n));
    };
    number("nv12",s->surfaces[index].nv12?1:0);number("slot",index);number("width",s->width);number("height",s->height);
    checked(napi_create_buffer_copy(a.env,sizeof(HANDLE),&handleValue,nullptr,&handleBuffer));
    checked(napi_set_named_property(a.env,result,"handle",handleBuffer));
    checked(napi_get_boolean(a.env,s->actualPointer.load(),&flag));
    checked(napi_set_named_property(a.env,result,"cursor",flag));
    return result;
}
napi_value release(Call& a){
    auto* s=a.stream();auto slot=a.integer(1);
    if(slot<poolSize){
        std::lock_guard lock(s->guard);
        if(s->published!=static_cast<int>(slot)){
            auto& ref=s->surfaces[slot];ref.held=false;
            if(s->ending){ref.texture=nullptr;ref.shared.close();}
        }
    }
    return a.empty();
}
napi_value setCursor(Call& a){
    auto* s=a.stream();s->pointer=a.flag(1);return a.empty();
}
napi_value cursorEnabled(Call& a){
    napi_value value;
    checked(napi_get_boolean(a.env,a.stream()->actualPointer.load(),&value));
    return value;
}
napi_value closeStream(Call& a){a.stream()->stop();return a.empty();}
}
NAPI_MODULE_INIT(){
    const napi_property_descriptor fields[]={
        {"open",nullptr,safe<openStream>,nullptr,nullptr,nullptr,napi_default,nullptr},
        {"poll",nullptr,safe<poll>,nullptr,nullptr,nullptr,napi_default,nullptr},
        {"release",nullptr,safe<release>,nullptr,nullptr,nullptr,napi_default,nullptr},
        {"cursorEnabled",nullptr,safe<cursorEnabled>,nullptr,nullptr,nullptr,napi_default,nullptr},
        {"cursor",nullptr,safe<setCursor>,nullptr,nullptr,nullptr,napi_default,nullptr},
        {"close",nullptr,safe<closeStream>,nullptr,nullptr,nullptr,napi_default,nullptr}
    };
    if(napi_define_properties(env,exports,std::size(fields),fields)!=napi_ok)return nullptr;
    return exports;
}