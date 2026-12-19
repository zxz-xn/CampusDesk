// CampusDesk local privacy curtain. A separate, disposable process owns
// the windows: no monitor power, login, cursor or display settings change.
// Closing the pipe or losing the active viewer releases every window.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <dwmapi.h>
#include <array>
#include <cwchar>
namespace {
constexpr wchar_t klass[]=L"CampusDesk.Privacy.1";
constexpr int emergency=0x3210;
constexpr DWORD excluded=0x11; // WDA_EXCLUDEFROMCAPTURE, Windows 10 2004+
constexpr ULONGLONG leaseMs=6500;
constexpr int userExit=20, unsafe=21, hotkeyBusy=22, changed=23, expired=24;
struct Displays {
    std::array<RECT,16> rects{};
    int count=0;
};
BOOL CALLBACK addScreen(HMONITOR monitor,HDC,LPRECT,LPARAM opaque) {
    auto& list=*reinterpret_cast<Displays*>(opaque);
    MONITORINFO info{sizeof(MONITORINFO)};
    if(!GetMonitorInfoW(monitor,&info)||list.count==static_cast<int>(list.rects.size()))return FALSE;
    list.rects[list.count++]=info.rcMonitor;
    return TRUE;
}
LRESULT CALLBACK proc(HWND win,UINT msg,WPARAM w,LPARAM l){
    switch(msg) {
    case WM_MOUSEACTIVATE:return MA_NOACTIVATE;
    case WM_NCHITTEST:return HTTRANSPARENT;
    case WM_CLOSE:PostQuitMessage(userExit);return 0;
    case WM_DISPLAYCHANGE:case WM_DWMCOMPOSITIONCHANGED:case WM_DPICHANGED:
        PostQuitMessage(changed);return 0;
    case WM_ENDSESSION:case WM_QUERYENDSESSION:
        PostQuitMessage(changed);return TRUE;
    case WM_POWERBROADCAST:
        if(w==PBT_APMSUSPEND)PostQuitMessage(changed);
        return TRUE;
    case WM_PAINT: {
        PAINTSTRUCT ps{};
        HDC dc=BeginPaint(win,&ps);
        RECT r{};GetClientRect(win,&r);
        FillRect(dc,&r,static_cast<HBRUSH>(GetStockObject(BLACK_BRUSH)));
        const int dpi=static_cast<int>(GetDpiForWindow(win));
        auto font=CreateFontW(-MulDiv(14,dpi,96),0,0,0,FW_NORMAL,FALSE,FALSE,FALSE,DEFAULT_CHARSET,
            OUT_DEFAULT_PRECIS,CLIP_DEFAULT_PRECIS,ANTIALIASED_QUALITY,DEFAULT_PITCH,L"Microsoft YaHei UI");
        auto old=SelectObject(dc,font);
        SetBkMode(dc,TRANSPARENT);SetTextColor(dc,RGB(132,149,147));
        r.top=r.bottom-MulDiv(94,dpi,96);r.bottom-=MulDiv(24,dpi,96);
        DrawTextW(dc,L"CampusDesk  ·  iPad 正在远程使用\n按 Ctrl + Alt + Shift + B 恢复屏幕并断开",-1,
            &r,DT_CENTER|DT_NOPREFIX|DT_WORDBREAK);
        SelectObject(dc,old);DeleteObject(font);
        EndPaint(win,&ps);return 0;
    }}
    return DefWindowProcW(win,msg,w,l);
}
bool protectedWindow(HWND win){
    DWORD value=0;
    return GetWindowDisplayAffinity(win,&value) && value==excluded;
}
struct Curtain {
    std::array<HWND,16> windows{};
    std::array<RECT,16> expected{};
    bool registered=false;
    ~Curtain(){
        for(HWND win:windows)if(win){ShowWindow(win,SW_HIDE);DestroyWindow(win);}
        if(registered)UnregisterHotKey(nullptr,emergency);
    }
    int prepare(HINSTANCE instance,bool checkOnly){
        BOOL composed=FALSE;
        if(FAILED(DwmIsCompositionEnabled(&composed))||!composed)return unsafe;
        WNDCLASSW wc{};wc.hInstance=instance;wc.lpfnWndProc=proc;
        wc.hbrBackground=static_cast<HBRUSH>(GetStockObject(BLACK_BRUSH));wc.lpszClassName=klass;
        if(!RegisterClassW(&wc))return unsafe;
        Displays displays{};
        if(checkOnly)displays.rects[displays.count++]=RECT{0,0,320,160};
        else {
            if(!EnumDisplayMonitors(nullptr,nullptr,addScreen,reinterpret_cast<LPARAM>(&displays))||displays.count<1)return unsafe;
            if(!RegisterHotKey(nullptr,emergency,MOD_ALT|MOD_CONTROL|MOD_SHIFT|MOD_NOREPEAT,'B'))return hotkeyBusy;
            registered=true;
        }
        // No window becomes visible until *all* monitors pass the tests.
        for(int i=0;i<displays.count;i++){
            const auto r=expected[i]=displays.rects[i];
            auto win=windows[i]=CreateWindowExW(WS_EX_NOACTIVATE|WS_EX_TOOLWINDOW|WS_EX_LAYERED|WS_EX_TRANSPARENT,
                klass,L"CampusDesk · 隐私屏",WS_POPUP,r.left,r.top,r.right-r.left,r.bottom-r.top,
                nullptr,nullptr,instance,nullptr);
            RECT actual{};
            if(!win||!SetLayeredWindowAttributes(win,0,255,LWA_ALPHA)||
                !SetWindowDisplayAffinity(win,excluded)||!protectedWindow(win)||
                !GetWindowRect(win,&actual)||!EqualRect(&r,&actual))return unsafe;
        }
        return 0;
    }
    bool show(){
        for(auto win:windows)if(win){
            if(!SetWindowPos(win,HWND_TOPMOST,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE|SWP_SHOWWINDOW) ||
                !IsWindowVisible(win) || !protectedWindow(win))return false;
            UpdateWindow(win);
        }
        return true;
    }
    bool healthy(){
        for(size_t i=0;i<windows.size()&&windows[i];i++){
            const auto win=windows[i];
            RECT r{};DWORD cloaked=0;
            // A desktop switch can cloak windows even while IsWindowVisible
            // stays true. Do not keep claiming privacy after that happens.
            if(!IsWindowVisible(win)||IsIconic(win)||!protectedWindow(win)||
               !(GetWindowLongPtrW(win,GWL_EXSTYLE)&WS_EX_TOPMOST)||
               !GetWindowRect(win,&r)||!EqualRect(&r,&expected[i])||
               FAILED(DwmGetWindowAttribute(win,DWMWA_CLOAKED,&cloaked,sizeof(cloaked)))||cloaked)return false;
        }
        return true;
    }
};
// Only a live parent pipe can arm a curtain. Do not accept file/console input.
int serve(HINSTANCE instance,bool simulate){
    auto in=GetStdHandle(STD_INPUT_HANDLE),out=GetStdHandle(STD_OUTPUT_HANDLE);
    if(GetFileType(in)!=FILE_TYPE_PIPE||GetFileType(out)!=FILE_TYPE_PIPE)return unsafe;
    Curtain curtain;
    auto last=GetTickCount64(),checked=last;
    bool armed=false;
    for(;;){
        DWORD available=0;
        if(!PeekNamedPipe(in,nullptr,0,nullptr,&available,nullptr))return 0;
        if(available>64)return unsafe;
        if(available){
            char bytes[64]{};
            DWORD read=0;
            if(!ReadFile(in,bytes,available,&read,nullptr)||read==0)return 0;
            for(DWORD i=0;i<read;i++){
                if(bytes[i]=='Q')return 0;
                if(bytes[i]!='P')return unsafe;
            }
            last=GetTickCount64();
            if(!armed){
                if(!simulate){
                    const int err=curtain.prepare(instance,false);
                    if(err)return err;
                    if(!PeekNamedPipe(in,nullptr,0,nullptr,&available,nullptr)||available||GetTickCount64()-last>=2000)return expired;
                    if(!curtain.show()||!curtain.healthy())return unsafe;
                }
                DWORD sent=0;
                if(!WriteFile(out,"ON\n",3,&sent,nullptr)||sent!=3)return unsafe;
                armed=true;
            }
        }
        const auto now=GetTickCount64();
        if(now-last>=leaseMs)return expired;
        if(armed&&!simulate&&now-checked>=500){
            if(!curtain.healthy())return changed;
            checked=now;
        }
        MSG msg{};
        for(int i=0;i<128 && PeekMessageW(&msg,nullptr,0,0,PM_REMOVE);i++){
            if(msg.message==WM_QUIT)return static_cast<int>(msg.wParam);
            if(msg.message==WM_HOTKEY && msg.wParam==emergency)return userExit;
            TranslateMessage(&msg);DispatchMessageW(&msg);
        }
        MsgWaitForMultipleObjectsEx(0,nullptr,45,QS_ALLINPUT,MWMO_INPUTAVAILABLE);
    }
}
}
int WINAPI wWinMain(HINSTANCE instance,HINSTANCE,PWSTR args,int){
    if(!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)&&
       !AreDpiAwarenessContextsEqual(GetThreadDpiAwarenessContext(),DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2))
        return unsafe;
    if(wcscmp(args,L"--check-window")==0){
        Curtain test;return test.prepare(instance,true); // hidden, no global hotkey
    }
    if(wcscmp(args,L"--test-pipe")==0)return serve(instance,true); // no HWND
    if(wcscmp(args,L"--cover")==0)return serve(instance,false);
    return unsafe;
}