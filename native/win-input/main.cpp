// CampusDesk: local, non-elevated desktop input sink. No network or shell.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <algorithm>
#include <array>
#include <charconv>
#include <iostream>
#include <string>
#include <string_view>
#include <unordered_map>

using View = std::string_view;

// Scan code set 1. Bit 8 represents the E0 prefix. Do not accept arbitrary
// numeric key codes from the transport. The Windows layout decides the text.
static const std::unordered_map<View, int> codes{
    {"Escape",1}, {"Digit1",2}, {"Digit2",3}, {"Digit3",4}, {"Digit4",5},
    {"Digit5",6}, {"Digit6",7}, {"Digit7",8}, {"Digit8",9}, {"Digit9",10},
    {"Digit0",11}, {"Minus",12}, {"Equal",13}, {"Backspace",14}, {"Tab",15},
    {"KeyQ",16}, {"KeyW",17}, {"KeyE",18}, {"KeyR",19}, {"KeyT",20},
    {"KeyY",21}, {"KeyU",22}, {"KeyI",23}, {"KeyO",24}, {"KeyP",25},
    {"BracketLeft",26}, {"BracketRight",27}, {"Enter",28}, {"ControlLeft",29},
    {"KeyA",30}, {"KeyS",31}, {"KeyD",32}, {"KeyF",33}, {"KeyG",34},
    {"KeyH",35}, {"KeyJ",36}, {"KeyK",37}, {"KeyL",38}, {"Semicolon",39},
    {"Quote",40}, {"Backquote",41}, {"ShiftLeft",42}, {"Backslash",43},
    {"KeyZ",44}, {"KeyX",45}, {"KeyC",46}, {"KeyV",47}, {"KeyB",48},
    {"KeyN",49}, {"KeyM",50}, {"Comma",51}, {"Period",52}, {"Slash",53},
    {"ShiftRight",54}, {"NumpadMultiply",55}, {"AltLeft",56}, {"Space",57},
    {"CapsLock",58}, {"F1",59}, {"F2",60}, {"F3",61}, {"F4",62},
    {"F5",63}, {"F6",64}, {"F7",65}, {"F8",66}, {"F9",67}, {"F10",68},
    {"NumLock",0x145}, {"ScrollLock",70}, {"Numpad7",71}, {"Numpad8",72},
    {"Numpad9",73}, {"NumpadSubtract",74}, {"Numpad4",75}, {"Numpad5",76},
    {"Numpad6",77}, {"NumpadAdd",78}, {"Numpad1",79}, {"Numpad2",80},
    {"Numpad3",81}, {"Numpad0",82}, {"NumpadDecimal",83}, {"IntlBackslash",86},
    {"F11",87}, {"F12",88}, {"NumpadEnter",0x11c}, {"ControlRight",0x11d},
    {"NumpadDivide",0x135}, {"AltRight",0x138}, {"Home",0x147},
    {"ArrowUp",0x148}, {"PageUp",0x149}, {"ArrowLeft",0x14b},
    {"ArrowRight",0x14d}, {"End",0x14f}, {"ArrowDown",0x150},
    {"PageDown",0x151}, {"Insert",0x152}, {"Delete",0x153},
    {"MetaLeft",0x15b}, {"MetaRight",0x15c}, {"ContextMenu",0x15d}
};

static bool ordinarySession() {
    DWORD session = 0;
    if (GetFileType(GetStdHandle(STD_INPUT_HANDLE)) != FILE_TYPE_PIPE ||
        !ProcessIdToSessionId(GetCurrentProcessId(), &session) || !session) return false;
    HANDLE token = nullptr;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return false;
    TOKEN_ELEVATION elevation{};
    DWORD size = 0;
    const bool ordinary = GetTokenInformation(token, TokenElevation, &elevation,
                                               sizeof(elevation), &size) && !elevation.TokenIsElevated;
    CloseHandle(token);
    return ordinary;
}

static bool defaultDesktop() {
    HDESK desk = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS);
    if (!desk) return false;
    wchar_t name[64]{};
    DWORD count = 0;
    const bool active = GetUserObjectInformationW(desk, UOI_NAME, name, sizeof(name), &count)
                        && _wcsicmp(name, L"Default") == 0;
    CloseDesktop(desk);
    return active;
}

static bool number(View field, int low, int high, int& value) {
    if (field.empty()) return false;
    const auto end = field.data() + field.size();
    const auto result = std::from_chars(field.data(), end, value);
    return result.ec == std::errc{} && result.ptr == end && value >= low && value <= high;
}

// MOUSEEVENTF_ABSOLUTE (without VIRTUALDESK) targets the captured primary
// monitor. Reserve its six outer physical pixels for local hot-corner tools.
// Clamp, never rescale: the rest of the desktop retains its original mapping.
static int inset(int value, int pixels) {
    const int margin = std::min(6, (pixels - 1) / 2);
    // Windows projects the unsigned 16-bit coordinate to floor(v * pixels / 65536).
    const int edge = margin ? 1 + (margin * 65536 - 1) / pixels : 0;
    return std::clamp(value, edge, 65535 - edge);
}

class Input {
    const bool dry;
    const int dryWidth;
    const int dryHeight;
    bool buttons[3]{};
    bool keys[512]{};
    bool warned = false;

    bool send(INPUT event) {
        if (dry) {
            if (event.type == INPUT_KEYBOARD) {
                std::cout << "K " << event.ki.wScan << ' ' << event.ki.dwFlags << '\n';
            } else {
                std::cout << "M " << event.mi.dwFlags << ' ' << event.mi.dx << ' ' << event.mi.dy
                          << ' ' << static_cast<LONG>(event.mi.mouseData) << '\n';
            }
            return true;
        }
        if (defaultDesktop() && SendInput(1, &event, sizeof(INPUT)) == 1) {
            warned = false;
            return true;
        }
        if (!warned) std::cerr << "Desktop input is unavailable or restricted.\n";
        warned = true;
        return false;
    }

    bool limitPosition(int& x, int& y) const {
        int width = dryWidth, height = dryHeight;
        if (!dry) {
            // Re-read physical bounds on rotation or monitor changes; the video
            // may be downscaled, and its encoded size is not the monitor size.
            MONITORINFO info{};
            info.cbSize = sizeof(info);
            const auto primary = MonitorFromPoint(POINT{0,0}, MONITOR_DEFAULTTOPRIMARY);
            if (!primary || !GetMonitorInfoW(primary, &info) ||
                !(info.dwFlags & MONITORINFOF_PRIMARY)) return false;
            width = info.rcMonitor.right - info.rcMonitor.left;
            height = info.rcMonitor.bottom - info.rcMonitor.top;
        }
        if (width <= 0 || height <= 0) return false;
        x = inset(x, width);
        y = inset(y, height);
        return true;
    }

    bool mouse(DWORD flags, int x = 0, int y = 0, int wheel = 0) {
        if ((flags & MOUSEEVENTF_MOVE) && !limitPosition(x, y)) {
            // A display transition must neither move to an unverified point
            // nor leave an already-held remote button stuck.
            flags &= MOUSEEVENTF_LEFTUP | MOUSEEVENTF_MIDDLEUP | MOUSEEVENTF_RIGHTUP;
            if (!flags) return false;
            x = y = 0;
        }
        INPUT event{};
        event.type = INPUT_MOUSE;
        event.mi.dx = x;
        event.mi.dy = y;
        event.mi.dwFlags = flags;
        event.mi.mouseData = static_cast<DWORD>(wheel);
        return send(event);
    }

    void key(int scan, bool down) {
        if (!down && !keys[scan]) return;  // Do not synthesize unrelated releases.
        INPUT event{};
        event.type = INPUT_KEYBOARD;
        event.ki.wScan = static_cast<WORD>(scan & 0xff);
        event.ki.dwFlags = KEYEVENTF_SCANCODE | ((scan & 256) ? KEYEVENTF_EXTENDEDKEY : 0)
                           | (down ? 0 : KEYEVENTF_KEYUP);
        if (send(event)) keys[scan] = down;
    }

    void button(int index, bool down, int x = 0, int y = 0, bool position = false) {
        if (buttons[index] == down) return;
        constexpr DWORD press[] = {MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_RIGHTDOWN};
        constexpr DWORD release[] = {MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTUP};
        const DWORD flags = (down ? press[index] : release[index])
                            | (position ? MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE : 0);
        if (mouse(flags, x, y)) buttons[index] = down;
    }

public:
    Input(bool dryRun, int width, int height) : dry(dryRun), dryWidth(width), dryHeight(height) {}

    void reset() {
        for (int i = 0; i < 3; ++i) if (buttons[i]) button(i, false);
        for (int i = 0; i < 512; ++i) if (keys[i]) key(i, false);
    }

    bool parse(View line) {
        std::array<View,5> args{};
        size_t count = 0;
        while (!line.empty()) {
            if (count == args.size()) return false;
            const size_t sep = line.find(' ');
            args[count++] = line.substr(0, sep);
            if (sep == View::npos) break;
            line.remove_prefix(sep + 1);
            if (line.empty()) return false;
        }
        int x, y, b, down, dy;
        if (count == 1 && args[0] == "reset") {
            reset();
        } else if (count == 3 && args[0] == "move" && number(args[1],0,65535,x)
                   && number(args[2],0,65535,y)) {
            mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, x, y);
        } else if (count == 5 && args[0] == "button" && number(args[1],0,2,b)
                   && number(args[2],0,1,down) && number(args[3],0,65535,x)
                   && number(args[4],0,65535,y)) {
            button(b, down != 0, x, y, true);
        } else if (count == 2 && args[0] == "wheel" && number(args[1],-4096,4096,dy)) {
            // 100 browser pixels correspond to one wheel detent. DOM positive Y is down.
            if (dy) mouse(MOUSEEVENTF_WHEEL, 0, 0, -(dy * WHEEL_DELTA / 100));
        } else if (count == 3 && args[0] == "key" && number(args[2],0,1,down)) {
            const auto it = codes.find(args[1]);
            if (it == codes.end()) return false;
            key(it->second, down != 0);
        } else return false;
        return true;
    }
};

int main(int argc, char** argv) {
    const bool dry = (argc == 2 || argc == 4) && View(argv[1]) == "--dry-run";
    if (argc != 1 && !dry) return 2;
    // Only a dry run can supply synthetic screen dimensions. A zero dimension
    // simulates missing monitor information without touching the user's cursor.
    int width = 1920, height = 1080;
    if (argc == 4 && (!number(argv[2], 0, 65536, width) ||
                      !number(argv[3], 0, 65536, height))) return 2;
    if (!dry && !ordinarySession()) {
        std::cerr << "Expected a non-elevated user session and a local input pipe.\n";
        return 3;
    }
    if (!dry && !SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) &&
        !SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE)) {
        std::cerr << "Cannot determine physical monitor coordinates.\n";
        return 4;
    }
    Input input(dry, width, height);
    std::string line;
    bool invalid = false;
    char c;
    // Process complete newline-delimited frames only; discard oversized frames in place.
    while (std::cin.get(c)) {
        if (c == '\n') {
            if ((invalid || !input.parse(line)) && dry) std::cout << "REJECT\n";
            line.clear();
            invalid = false;
        } else if (line.size() >= 128 || c < ' ' || c > '~') invalid = true;
        else if (!invalid) line.push_back(c);
    }
    input.reset();
    return 0;
}
