// 仅供显式原生输入验收。只发给隔离测试窗口的 PID，不向当前前台全局广播按键。
import AppKit
import Carbon
import CoreGraphics
import Foundation

struct DriverError: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

func sourceID(_ source: TISInputSource) throws -> String {
    guard let value = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) else {
        throw DriverError("输入源缺少 ID")
    }
    return Unmanaged<CFString>.fromOpaque(value).takeUnretainedValue() as String
}

func currentKeyboardSource() throws -> TISInputSource {
    guard let source = TISCopyCurrentKeyboardInputSource() else {
        throw DriverError("当前会话没有可访问的键盘输入源")
    }
    return source.takeRetainedValue()
}

func emit(_ value: [String: String]) throws {
    let bytes = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
    FileHandle.standardOutput.write(bytes)
    FileHandle.standardOutput.write(Data([10]))
}

func activate(_ app: NSRunningApplication) throws {
    _ = app.activate(options: [])
    let deadline = Date().addingTimeInterval(3)
    while NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier {
        if Date() >= deadline { throw DriverError("未能把隔离验收窗口置前；未发键") }
        RunLoop.current.run(until: Date().addingTimeInterval(0.04))
    }
}

func run() throws {
    guard CommandLine.arguments.count == 2, let pid = Int32(CommandLine.arguments[1]),
          let target = NSRunningApplication(processIdentifier: pid),
          target.bundleIdentifier == "com.github.Electron" else {
        throw DriverError("只接受已启动的隔离 Electron 验收 PID")
    }
    guard CGPreflightPostEventAccess() else { throw DriverError("没有 Quartz 发键权限，不请求或更改权限") }
    let originalApp = NSWorkspace.shared.frontmostApplication
    let originalSource = try currentKeyboardSource()
    let originalID = try sourceID(originalSource)
    let pinyin = "com.apple.inputmethod.SCIM.ITABC"
    guard let catalog = TISCreateInputSourceList(nil, true)?.takeRetainedValue() else {
        throw DriverError("系统未返回已安装的键盘输入源")
    }
    let entries = (0..<CFArrayGetCount(catalog)).map { index in
        Unmanaged<TISInputSource>.fromOpaque(CFArrayGetValueAtIndex(catalog, index)).takeUnretainedValue()
    }
    func enabled(_ source: TISInputSource) -> Bool {
        guard let flag = TISGetInputSourceProperty(source, kTISPropertyInputSourceIsEnabled) else { return false }
        return CFBooleanGetValue(Unmanaged<CFBoolean>.fromOpaque(flag).takeUnretainedValue())
    }
    guard let input = try entries.first(where: { try sourceID($0) == pinyin }), enabled(input) else {
        throw DriverError("系统简体拼音未启用；不代为修改设置")
    }
    if originalID != pinyin {
        guard let parent = try entries.first(where: { try sourceID($0) == "com.apple.inputmethod.SCIM" }), enabled(parent) else {
            throw DriverError("Apple 拼音模式的父输入源未启用，系统不允许切入；不修改输入法设置")
        }
    }
    try activate(target)
    let selection = originalID == pinyin ? noErr : TISSelectInputSource(input)
    defer {
        let restored = originalID == pinyin ? noErr : TISSelectInputSource(originalSource)
        RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        let selectedID = try? sourceID(currentKeyboardSource())
        try? emit(["event": "restored", "source": originalID, "actual": selectedID ?? "unavailable", "status": String(restored)])
        if let originalApp, originalApp.processIdentifier != pid {
            _ = originalApp.activate(options: [])
        }
    }
    guard selection == noErr else { throw DriverError("临时选择 Apple 拼音失败：\(selection)") }
    let deadline = Date().addingTimeInterval(3)
    while try sourceID(currentKeyboardSource()) != pinyin {
        if Date() >= deadline { throw DriverError("Apple 拼音未成为当前输入源；未发键") }
        RunLoop.current.run(until: Date().addingTimeInterval(0.04))
    }
    try emit(["event": "ready", "before": originalID, "selected": pinyin, "pid": String(pid)])

    let keyCodes: [Substring: CGKeyCode] = [
        "n": CGKeyCode(kVK_ANSI_N), "i": CGKeyCode(kVK_ANSI_I), "h": CGKeyCode(kVK_ANSI_H),
        "a": CGKeyCode(kVK_ANSI_A), "o": CGKeyCode(kVK_ANSI_O), "space": CGKeyCode(kVK_Space),
        "escape": CGKeyCode(kVK_Escape), "period": CGKeyCode(kVK_ANSI_Period), "s": CGKeyCode(kVK_ANSI_S),
    ]
    while let line = readLine(), line != "done" {
        for token in line.split(separator: " ") {
            let command = token == "cmd-s"
            let key = command ? Substring("s") : token
            guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                  try sourceID(currentKeyboardSource()) == pinyin,
                  let code = keyCodes[key],
                  let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
                  let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) else {
                throw DriverError("目标窗口、输入源或按键不再符合验收条件；已停止发键")
            }
            if command { down.flags = .maskCommand; up.flags = .maskCommand }
            down.postToPid(pid)
            up.postToPid(pid)
            RunLoop.current.run(until: Date().addingTimeInterval(0.045))
        }
        try emit(["event": "keys", "keys": line])
    }
}

do { try run() } catch {
    try emit(["event": "error", "message": String(describing: error)])
    exit(1)
}
