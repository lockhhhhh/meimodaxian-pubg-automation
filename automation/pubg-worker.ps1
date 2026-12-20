# PUBG external automation worker (Windows PowerShell 5.1 / .NET Framework).
# Read JSON lines from stdin, write JSON lines to stdout. No game memory access.
# All code and diagnostics are ASCII to avoid Windows PowerShell encoding issues.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$nativeCode = @'
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class PubgNative
{
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X, Y; }

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr extra);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hWnd, int command);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern IntPtr SetFocus(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] private static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
    [DllImport("user32.dll")] private static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] private static extern uint MapVirtualKey(uint code, uint mapType);
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageName(IntPtr handle, uint flags, StringBuilder name, ref uint size);

    static PubgNative()
    {
        try { SetProcessDPIAware(); } catch { }
    }

    public static string GetTitle(IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero) return "";
        int length = GetWindowTextLength(hWnd);
        if (length <= 0) return "";
        StringBuilder builder = new StringBuilder(length + 2);
        GetWindowText(hWnd, builder, builder.Capacity);
        return builder.ToString();
    }

    public static IntPtr FindMainWindow(int pid)
    {
        IntPtr best = IntPtr.Zero;
        long bestScore = -1;
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
        {
            uint owner;
            GetWindowThreadProcessId(hWnd, out owner);
            if (owner != (uint)pid || !IsWindowVisible(hWnd)) return true;
            RECT rect;
            if (!GetWindowRect(hWnd, out rect)) return true;
            long width = Math.Max(0, rect.Right - rect.Left);
            long height = Math.Max(0, rect.Bottom - rect.Top);
            long area = width * height;
            if (area < 20000) return true;
            string title = GetTitle(hWnd);
            long score = area + (title.Length > 0 ? 100000000L : 0L);
            if (score > bestScore)
            {
                bestScore = score;
                best = hWnd;
            }
            return true;
        }, IntPtr.Zero);
        return best;
    }

    public static int[] GetClientScreenRect(IntPtr hWnd)
    {
        RECT rect;
        if (hWnd == IntPtr.Zero || !GetClientRect(hWnd, out rect)) return new int[] { 0, 0, 0, 0 };
        POINT point = new POINT();
        point.X = 0;
        point.Y = 0;
        ClientToScreen(hWnd, ref point);
        return new int[] { point.X, point.Y, Math.Max(0, rect.Right - rect.Left), Math.Max(0, rect.Bottom - rect.Top) };
    }

    public static bool IsAlive(int pid)
    {
        try
        {
            Process process = Process.GetProcessById(pid);
            return !process.HasExited;
        }
        catch { return false; }
    }

    public static string GetExePath(int pid)
    {
        IntPtr handle = OpenProcess(0x1000, false, pid);
        if (handle == IntPtr.Zero) return "";
        try
        {
            StringBuilder builder = new StringBuilder(1024);
            uint size = (uint)builder.Capacity;
            if (!QueryFullProcessImageName(handle, 0, builder, ref size)) return "";
            return builder.ToString();
        }
        finally { CloseHandle(handle); }
    }

    public static int GetForegroundPid()
    {
        uint pid;
        GetWindowThreadProcessId(GetForegroundWindow(), out pid);
        return (int)pid;
    }

    public static bool IsForeground(int pid)
    {
        return GetForegroundPid() == pid;
    }

    public static bool Activate(IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero) return false;
        try
        {
            if (IsIconic(hWnd)) ShowWindow(hWnd, 9);
            uint ignored;
            uint fgThread = GetWindowThreadProcessId(GetForegroundWindow(), out ignored);
            uint currentThread = GetCurrentThreadId();
            bool attached = false;
            try
            {
                if (fgThread != 0 && fgThread != currentThread) attached = AttachThreadInput(currentThread, fgThread, true);
                // SW_RESTORE (9) keeps the target visible; SW_SHOW (5) from this
                // attached worker thread was observed hiding the target window.
                ShowWindow(hWnd, 9);
                BringWindowToTop(hWnd);
                SetForegroundWindow(hWnd);
                SetFocus(hWnd);
            }
            finally
            {
                if (attached) AttachThreadInput(currentThread, fgThread, false);
            }
            uint owner;
            GetWindowThreadProcessId(hWnd, out owner);
            for (int i = 0; i < 14; i++)
            {
                if (GetForegroundPid() == (int)owner) return true;
                Thread.Sleep(30);
                SetForegroundWindow(hWnd);
            }
            return GetForegroundPid() == (int)owner;
        }
        catch { return false; }
    }

    private static void FocusOrThrow(int pid, IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero) throw new Exception("GAME_WINDOW_NOT_FOUND");
        if (!Activate(hWnd)) throw new Exception("GAME_NOT_FOREGROUND");
    }

    public static double[] Capture(int pid, string path)
    {
        IntPtr hWnd = FindMainWindow(pid);
        if (hWnd == IntPtr.Zero) throw new Exception("GAME_WINDOW_NOT_FOUND");
        Activate(hWnd);
        Thread.Sleep(180);
        int[] rect = GetClientScreenRect(hWnd);
        int width = rect[2];
        int height = rect[3];
        if (width < 320 || height < 200) throw new Exception("GAME_WINDOW_TOO_SMALL");
        string directory = System.IO.Path.GetDirectoryName(path);
        if (!string.IsNullOrEmpty(directory)) System.IO.Directory.CreateDirectory(directory);

        using (Bitmap bitmap = new Bitmap(width, height, PixelFormat.Format24bppRgb))
        {
            using (Graphics graphics = Graphics.FromImage(bitmap))
            {
                graphics.CopyFromScreen(rect[0], rect[1], 0, 0, new Size(width, height), CopyPixelOperation.SourceCopy);
            }
            bitmap.Save(path, ImageFormat.Png);
            double sum = 0;
            long samples = 0;
            for (int y = 0; y < height; y += 16)
            {
                for (int x = 0; x < width; x += 16)
                {
                    Color color = bitmap.GetPixel(x, y);
                    sum += 0.2126 * color.R + 0.7152 * color.G + 0.0722 * color.B;
                    samples++;
                }
            }
            return new double[] { width, height, samples > 0 ? sum / samples : 0 };
        }
    }

    public static void Click(int pid, double normalizedX, double normalizedY, string button, int count, int holdMs)
    {
        IntPtr hWnd = FindMainWindow(pid);
        FocusOrThrow(pid, hWnd);
        int[] rect = GetClientScreenRect(hWnd);
        double nx = Math.Max(0, Math.Min(1, normalizedX));
        double ny = Math.Max(0, Math.Min(1, normalizedY));
        int x = rect[0] + (int)Math.Round(nx * Math.Max(1, rect[2] - 1));
        int y = rect[1] + (int)Math.Round(ny * Math.Max(1, rect[3] - 1));
        SetCursorPos(x, y);
        Thread.Sleep(55);

        string name = (button ?? "left").ToLowerInvariant();
        uint down = 0x0002, up = 0x0004;
        if (name == "right") { down = 0x0008; up = 0x0010; }
        else if (name == "middle") { down = 0x0020; up = 0x0040; }

        int times = Math.Max(1, count);
        int hold = Math.Max(20, holdMs);
        for (int i = 0; i < times; i++)
        {
            mouse_event(down, 0, 0, 0, UIntPtr.Zero);
            Thread.Sleep(hold);
            mouse_event(up, 0, 0, 0, UIntPtr.Zero);
            if (i + 1 < times) Thread.Sleep(90);
        }
    }

    private static void SendMouseButton(string button, bool down)
    {
        string name = (button ?? "left").ToLowerInvariant();
        uint flag = 0x0002u;
        if (name == "right") flag = 0x0008u;
        else if (name == "middle") flag = 0x0020u;
        if (!down) flag <<= 1;
        mouse_event(flag, 0, 0, 0, UIntPtr.Zero);
    }

    public static void MouseDown(int pid, string button)
    {
        IntPtr hWnd = FindMainWindow(pid);
        FocusOrThrow(pid, hWnd);
        SendMouseButton(button, true);
    }

    public static void MouseUp(int pid, string button)
    {
        IntPtr hWnd = FindMainWindow(pid);
        FocusOrThrow(pid, hWnd);
        SendMouseButton(button, false);
    }

    public static void MoveMouse(int pid, double normalizedX, double normalizedY)
    {
        IntPtr hWnd = FindMainWindow(pid);
        FocusOrThrow(pid, hWnd);
        int[] rect = GetClientScreenRect(hWnd);
        double nx = Math.Max(0, Math.Min(1, normalizedX));
        double ny = Math.Max(0, Math.Min(1, normalizedY));
        SetCursorPos(rect[0] + (int)Math.Round(nx * Math.Max(1, rect[2] - 1)),
                     rect[1] + (int)Math.Round(ny * Math.Max(1, rect[3] - 1)));
    }

    public static void PressKey(int pid, byte virtualKey, int holdMs)
    {
        IntPtr hWnd = FindMainWindow(pid);
        FocusOrThrow(pid, hWnd);
        SendKey(virtualKey, true);
        Thread.Sleep(Math.Max(25, holdMs));
        SendKey(virtualKey, false);
    }

    private static void SendKey(byte virtualKey, bool down)
    {
        byte scan = (byte)MapVirtualKey((uint)virtualKey, 0);
        bool extended = (virtualKey >= 0x21 && virtualKey <= 0x28) || virtualKey == 0x2D || virtualKey == 0x24 || virtualKey == 0x23;
        uint flags = extended ? 1u : 0u;
        keybd_event(virtualKey, scan, flags | (down ? 0u : 2u), UIntPtr.Zero);
    }

    public static void KeyDown(int pid, byte virtualKey)
    {
        IntPtr hWnd = FindMainWindow(pid);
        FocusOrThrow(pid, hWnd);
        SendKey(virtualKey, true);
    }

    public static void KeyUp(int pid, byte virtualKey)
    {
        IntPtr hWnd = FindMainWindow(pid);
        FocusOrThrow(pid, hWnd);
        SendKey(virtualKey, false);
    }

    public static void MoveMouseRelative(int pid, int dx, int dy, int steps, int stepMs)
    {
        IntPtr hWnd = FindMainWindow(pid);
        FocusOrThrow(pid, hWnd);
        int count = Math.Max(1, Math.Min(240, steps));
        int pause = Math.Max(0, Math.Min(250, stepMs));
        for (int i = 0; i < count; i++)
        {
            int nextX = (int)Math.Round(dx * (i + 1) / (double)count);
            int nextY = (int)Math.Round(dy * (i + 1) / (double)count);
            int prevX = (int)Math.Round(dx * i / (double)count);
            int prevY = (int)Math.Round(dy * i / (double)count);
            mouse_event(0x0001u, unchecked((uint)(nextX - prevX)), unchecked((uint)(nextY - prevY)), 0, UIntPtr.Zero);
            if (i + 1 < count && pause > 0) Thread.Sleep(pause);
        }
    }
}
'@

Add-Type -TypeDefinition $nativeCode -ReferencedAssemblies System.Drawing

# ----------------------------- Windows OCR -----------------------------
$script:OcrEngine = $null
$script:OcrError = $null
$script:AsTaskGeneric = $null
try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $script:AsTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
    [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] > $null
    [Windows.Storage.FileAccessMode, Windows.Storage, ContentType = WindowsRuntime] > $null
    [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] > $null
    [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime] > $null
    [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] > $null
    [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType = WindowsRuntime] > $null
    [Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime] > $null
    $language = New-Object Windows.Globalization.Language 'zh-Hans-CN'
    $script:OcrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
    if (-not $script:OcrEngine) {
        $script:OcrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    }
    if (-not $script:OcrEngine) { $script:OcrError = 'OCR_ENGINE_UNAVAILABLE' }
} catch {
    $script:OcrError = $_.Exception.Message
    $script:OcrEngine = $null
}

function Await-WinRt {
    param($Operation, [Type]$ResultType)
    $method = $script:AsTaskGeneric.MakeGenericMethod($ResultType)
    $task = $method.Invoke($null, @($Operation))
    $task.Wait(-1) | Out-Null
    return $task.Result
}

function Get-OcrResult {
    param([string]$Path)
    if (-not $script:OcrEngine) {
        return [ordered]@{ available = $false; error = [string]$script:OcrError; text = ''; lines = @() }
    }
    $stream = $null
    $bitmap = $null
    try {
        $file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
        $stream = Await-WinRt ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
        $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $result = Await-WinRt ($script:OcrEngine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

        $lines = New-Object System.Collections.ArrayList
        foreach ($line in $result.Lines) {
            $words = New-Object System.Collections.ArrayList
            foreach ($word in $line.Words) {
                $rect = $word.BoundingRect
                [void]$words.Add([ordered]@{
                    text = [string]$word.Text
                    x = [math]::Round([double]$rect.X, 2)
                    y = [math]::Round([double]$rect.Y, 2)
                    w = [math]::Round([double]$rect.Width, 2)
                    h = [math]::Round([double]$rect.Height, 2)
                })
            }
            [void]$lines.Add([ordered]@{
                text = [string]$line.Text
                words = @($words.ToArray())
            })
        }
        return [ordered]@{
            available = $true
            language = 'zh-Hans-CN'
            text = [string]$result.Text
            lines = @($lines.ToArray())
        }
    } finally {
        if ($bitmap) { try { $bitmap.Dispose() } catch { } }
        if ($stream) { try { $stream.Dispose() } catch { } }
    }
}

# ----------------------------- Win32 helpers -----------------------------

function Get-ProbeResult {
    $processes = New-Object System.Collections.ArrayList
    foreach ($process in @(Get-Process -Name 'TslGame' -ErrorAction SilentlyContinue)) {
        $exePath = ''
        try { $exePath = [string]$process.Path } catch { }
        $hwnd = [PubgNative]::FindMainWindow($process.Id)
        $title = ''
        if ($hwnd -ne [IntPtr]::Zero) { $title = [PubgNative]::GetTitle($hwnd) }
        [void]$processes.Add([ordered]@{
            pid = [int]$process.Id
            name = [string]$process.ProcessName
            exePath = $exePath
            windowHandle = [long]$hwnd
            windowTitle = $title
            responding = $true
        })
    }

    $related = New-Object System.Collections.ArrayList
    foreach ($process in @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match '^(TslGame_BE|ExecPubg|BEService|Beservice|BattlEye)' } | Select-Object -First 8)) {
        [void]$related.Add([ordered]@{ pid = [int]$process.Id; name = [string]$process.ProcessName })
    }

    return [ordered]@{
        processes = @($processes.ToArray())
        related = @($related.ToArray())
        foregroundPid = [int][PubgNative]::GetForegroundPid()
        timestamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    }
}

function Get-InspectResult {
    param([int]$PidValue, [bool]$Activate = $false)
    $alive = [PubgNative]::IsAlive($PidValue)
    $exePath = ''
    $hwnd = [IntPtr]::Zero
    $title = ''
    $rect = @(0, 0, 0, 0)
    if ($alive) {
        $exePath = [PubgNative]::GetExePath($PidValue)
        $hwnd = [PubgNative]::FindMainWindow($PidValue)
        if ($hwnd -ne [IntPtr]::Zero) {
            $title = [PubgNative]::GetTitle($hwnd)
            $rect = [PubgNative]::GetClientScreenRect($hwnd)
            if ($Activate) { [void][PubgNative]::Activate($hwnd) }
        }
    }
    $fileName = ''
    if ($exePath) { $fileName = [System.IO.Path]::GetFileName($exePath) }
    $validProcess = ($alive -and ($fileName -ieq 'TslGame.exe'))
    $connected = ($validProcess -and ($hwnd -ne [IntPtr]::Zero))
    return [ordered]@{
        alive = [bool]$alive
        connected = [bool]$connected
        validProcess = [bool]$validProcess
        pid = $PidValue
        exePath = $exePath
        windowHandle = [long]$hwnd
        windowTitle = $title
        foreground = [bool][PubgNative]::IsForeground($PidValue)
        clientX = [int]$rect[0]
        clientY = [int]$rect[1]
        clientWidth = [int]$rect[2]
        clientHeight = [int]$rect[3]
    }
}

function Convert-KeyToVk {
    param([string]$Key)
    $name = ([string]$Key).Trim().ToUpperInvariant()
    switch -Regex ($name) {
        '^F([1-9]|1[0-2])$' { return [byte](0x6F + [int]$Matches[1]) }
        '^(ENTER|RETURN)$' { return [byte]0x0D }
        '^(ESC|ESCAPE)$' { return [byte]0x1B }
        '^TAB$' { return [byte]0x09 }
        '^SPACE$' { return [byte]0x20 }
        '^(SHIFT|SHIFTLEFT)$' { return [byte]0x10 }
        '^(CTRL|CONTROL)$' { return [byte]0x11 }
        '^ALT$' { return [byte]0x12 }
        '^(BACKSPACE|BACK)$' { return [byte]0x08 }
        '^DELETE$' { return [byte]0x2E }
        '^UP$' { return [byte]0x26 }
        '^DOWN$' { return [byte]0x28 }
        '^LEFT$' { return [byte]0x25 }
        '^RIGHT$' { return [byte]0x27 }
        '^(,|COMMA|<)$' { return [byte]0xBC }
        '^(\.|PERIOD|>)$' { return [byte]0xBE }
        '^(/|SLASH|\?)$' { return [byte]0xBF }
        '^(;|SEMICOLON|:)$' { return [byte]0xBA }
        '^[A-Z0-9]$' { return [byte][int][char]$name[0] }
        default { throw "UNKNOWN_KEY:$name" }
    }
}

function Invoke-InputActions {
    param([int]$PidValue, $Actions)
    $list = @($Actions)
    $executed = 0
    $heldKeys = New-Object System.Collections.ArrayList
    $heldMouse = New-Object System.Collections.ArrayList
    try {
        foreach ($action in $list) {
            $type = [string]$action.type
            switch ($type) {
                'click' {
                    [PubgNative]::Click($PidValue, [double]$action.nx, [double]$action.ny, [string]$action.button, [int]$action.count, [int]$action.holdMs)
                }
                'move' {
                    [PubgNative]::MoveMouse($PidValue, [double]$action.nx, [double]$action.ny)
                }
                'moveRelative' {
                    [PubgNative]::MoveMouseRelative($PidValue, [int]$action.dx, [int]$action.dy, [int]$action.steps, [int]$action.stepMs)
                }
                'key' {
                    $vk = Convert-KeyToVk ([string]$action.key)
                    [PubgNative]::PressKey($PidValue, [byte]$vk, [int]$action.holdMs)
                }
                'keyDown' {
                    $vk = Convert-KeyToVk ([string]$action.key)
                    [PubgNative]::KeyDown($PidValue, [byte]$vk)
                    [void]$heldKeys.Add([byte]$vk)
                }
                'keyUp' {
                    $vk = Convert-KeyToVk ([string]$action.key)
                    [PubgNative]::KeyUp($PidValue, [byte]$vk)
                    [void]$heldKeys.Remove([byte]$vk)
                }
                'mouseDown' {
                    $button = [string]$action.button
                    [PubgNative]::MouseDown($PidValue, $button)
                    [void]$heldMouse.Add($button.ToLowerInvariant())
                }
                'mouseUp' {
                    $button = [string]$action.button
                    [PubgNative]::MouseUp($PidValue, $button)
                    [void]$heldMouse.Remove($button.ToLowerInvariant())
                }
                'wait' {
                    $ms = [int]$action.ms
                    if ($ms -gt 0) { Start-Sleep -Milliseconds $ms }
                }
                default { throw "UNKNOWN_ACTION:$type" }
            }
            $executed++
        }
    } finally {
        for ($i = $heldKeys.Count - 1; $i -ge 0; $i--) {
            try { [PubgNative]::KeyUp($PidValue, [byte]$heldKeys[$i]) } catch { }
        }
        for ($i = $heldMouse.Count - 1; $i -ge 0; $i--) {
            try { [PubgNative]::MouseUp($PidValue, [string]$heldMouse[$i]) } catch { }
        }
    }
    return $executed
}

function Write-Response {
    param($Payload)
    $json = $Payload | ConvertTo-Json -Depth 14 -Compress
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
}

# ----------------------------- Request loop -----------------------------

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }

    $request = $null
    $requestId = 0
    try {
        $request = $line | ConvertFrom-Json
        if ($null -ne $request.id) { $requestId = $request.id }
    } catch {
        Write-Response ([ordered]@{ id = 0; ok = $false; error = 'INVALID_JSON' })
        continue
    }

    $command = [string]$request.cmd
    try {
        switch ($command) {
            'ping' {
                $data = [ordered]@{
                    pong = $true
                    workerPid = $PID
                    ocrAvailable = [bool]($script:OcrEngine -ne $null)
                    ocrError = [string]$script:OcrError
                    version = '1.0.0'
                }
                Write-Response ([ordered]@{ id = $requestId; ok = $true; data = $data })
            }
            'probe' {
                Write-Response ([ordered]@{ id = $requestId; ok = $true; data = (Get-ProbeResult) })
            }
            'inspect' {
                $data = Get-InspectResult -PidValue ([int]$request.pid) -Activate ([bool]$request.activate)
                Write-Response ([ordered]@{ id = $requestId; ok = $true; data = $data })
            }
            'snapshot' {
                $pidValue = [int]$request.pid
                $info = Get-InspectResult -PidValue $pidValue -Activate $false
                if (-not $info.alive) { throw 'GAME_EXITED' }
                if (-not $info.connected) { throw 'GAME_NOT_ATTACHED' }
                $path = [string]$request.path
                if ([string]::IsNullOrWhiteSpace($path)) { throw 'CAPTURE_PATH_REQUIRED' }
                $capture = [PubgNative]::Capture($pidValue, $path)
                $ocr = Get-OcrResult -Path $path
                $data = [ordered]@{
                    pid = $pidValue
                    width = [int]$capture[0]
                    height = [int]$capture[1]
                    brightness = [math]::Round([double]$capture[2], 2)
                    path = $path
                    foreground = [bool][PubgNative]::IsForeground($pidValue)
                    ocr = $ocr
                    timestamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                }
                Write-Response ([ordered]@{ id = $requestId; ok = $true; data = $data })
            }
            'input' {
                $pidValue = [int]$request.pid
                $info = Get-InspectResult -PidValue $pidValue -Activate $false
                if (-not $info.alive) { throw 'GAME_EXITED' }
                if (-not $info.connected) { throw 'GAME_NOT_ATTACHED' }
                $executed = Invoke-InputActions -PidValue $pidValue -Actions $request.actions
                Write-Response ([ordered]@{ id = $requestId; ok = $true; data = [ordered]@{ executed = [int]$executed } })
            }
            'shutdown' {
                Write-Response ([ordered]@{ id = $requestId; ok = $true; data = [ordered]@{ stopped = $true } })
                break
            }
            default {
                throw "UNKNOWN_COMMAND:$command"
            }
        }
    } catch {
        Write-Response ([ordered]@{ id = $requestId; ok = $false; error = [string]$_.Exception.Message })
    }
    if ($command -eq 'shutdown') { break }
}
