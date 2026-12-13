import ApplicationServices
import Carbon
import Foundation

func property<T: AnyObject>(_ source: TISInputSource, _ key: CFString, _: T.Type) -> T? {
    guard let pointer = TISGetInputSourceProperty(source, key) else { return nil }
    return Unmanaged<T>.fromOpaque(pointer).takeUnretainedValue()
}

let sources = TISCreateInputSourceList(nil, true).takeRetainedValue()
let chinese = (0..<CFArrayGetCount(sources)).compactMap { index -> [String: Any]? in
    let source = Unmanaged<TISInputSource>.fromOpaque(CFArrayGetValueAtIndex(sources, index)).takeUnretainedValue()
    guard let languages = property(source, kTISPropertyInputSourceLanguages, CFArray.self) as? [String],
          languages.contains(where: { $0.lowercased().hasPrefix("zh") }),
          let id = property(source, kTISPropertyInputSourceID, CFString.self),
          let enabled = property(source, kTISPropertyInputSourceIsEnabled, CFBoolean.self) else { return nil }
    return ["id": id as String, "languages": languages, "enabled": CFBooleanGetValue(enabled)]
}
let current = TISCopyCurrentKeyboardInputSource().takeRetainedValue()
let currentId = property(current, kTISPropertyInputSourceID, CFString.self) as String?
let report: [String: Any] = [
    "currentInputSource": currentId as Any,
    "chineseInputSources": chinese,
    "postEventAccess": CGPreflightPostEventAccess(),
    "listenEventAccess": CGPreflightListenEventAccess(),
    "accessibilityTrusted": AXIsProcessTrusted(),
    "nativeCompositionAcceptance": "not-run"
]
let data = try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
FileHandle.standardOutput.write(data)
FileHandle.standardOutput.write(Data([10]))
