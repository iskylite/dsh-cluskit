// Test-only macOS AX witness. Never changes Accessibility settings or acts on another PID.
import ApplicationServices
import Foundation

func fail(_ message: String, _ code: Int32) -> Never {
  FileHandle.standardError.write(Data((message + "\n").utf8))
  exit(code)
}
guard CommandLine.arguments.count == 4,
      let owner = pid_t(CommandLine.arguments[1]), owner > 1,
      ["scheduled", "active", "combined"].contains(CommandLine.arguments[2]),
      CommandLine.arguments[3] == "cancel" || (CommandLine.arguments[2] == "combined" && CommandLine.arguments[3] == "quit") else {
  fail("Usage: swift m12-desktop-native-alert.swift PID scheduled|active|combined cancel|quit", 2)
}
guard AXIsProcessTrusted() else {
  fail("Native quit validation requires an already-authorized Accessibility test process.", 3)
}
let expected = CommandLine.arguments[2]
let approving = CommandLine.arguments[3] == "quit"
let app = AXUIElementCreateApplication(owner)
func read(_ element: AXUIElement, _ field: String) -> CFTypeRef? {
  var result: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, field as CFString, &result) == .success ? result : nil
}
func text(_ element: AXUIElement, _ field: String) -> String {
  return read(element, field) as? String ?? ""
}
func children(_ element: AXUIElement, depth: Int = 0) -> [AXUIElement] {
  guard depth < 6 else { return [] }
  let direct = read(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
  return direct + direct.flatMap { children($0, depth: depth + 1) }
}
let deadline = ProcessInfo.processInfo.systemUptime + 12
while ProcessInfo.processInfo.systemUptime < deadline {
  // An ownerless NSAlert may not appear in AXWindows or System Events; the native
  // runModal loop still exposes its focused AXDialog to this independent process.
  if let raw = read(app, kAXFocusedWindowAttribute), CFGetTypeID(raw) == AXUIElementGetTypeID() {
    let focused = raw as! AXUIElement
    if text(focused, kAXSubroleAttribute) == "AXDialog" {
      let rows = children(focused)
      let words = rows.filter { text($0,kAXRoleAttribute) == "AXStaticText" }.map { text($0,kAXValueAttribute) }
      let title = words.first { $0.contains("退出 DeepSeek") || $0.contains("Quit DeepSeek") }
      let details = words.joined(separator:" ")
      let active = details.localizedCaseInsensitiveContains("running tasks will be interrupted") || details.contains("当前正在运行的任务将会中断")
      let scheduled = details.localizedCaseInsensitiveContains("scheduled tasks will not run") || details.contains("定时任务不会运行")
      if title != nil {
        guard active == (expected != "scheduled"), scheduled == (expected != "active") else {
          fail("Native quit copy did not match \(expected): \(words.joined(separator: " / "))", 4)
        }
        let buttons = rows.filter { text($0,kAXRoleAttribute) == "AXButton" }
        guard let quit = buttons.first(where: { ["退出", "Quit"].contains(text($0,kAXTitleAttribute)) }),
              let cancel = buttons.first(where: { ["取消", "Cancel"].contains(text($0,kAXTitleAttribute)) }) else {
          fail("Native quit alert does not expose the expected platform controls.", 5)
        }
        let target = approving ? quit : cancel
        let decision = approving ? "Quit" : "Cancel"
        var buttonOwner: pid_t = 0
        guard AXUIElementGetPid(target, &buttonOwner) == .success, buttonOwner == owner else {
          fail("Refusing to interact with a different app.", 6)
        }
        let click = AXUIElementPerformAction(target, kAXPressAction as CFString)
        guard click == .success else { fail("Native \(decision) AXPress failed: \(click.rawValue)", 7) }
        print("\(expected): \(words.joined(separator: " / ")) / actual \(decision) (AXPress)")
        exit(0)
      }
    }
  }
  Thread.sleep(forTimeInterval: 0.10)
}
fail("Could not identify a focused owned native quit alert within 12 seconds.", 8)
