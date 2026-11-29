"""Modify generated simulator copies only. Release sources stay untouched."""
import sys
from pathlib import Path
import plistlib

root = Path(sys.argv[1])
kind = sys.argv[2]

def replace(path, old, new):
    content = path.read_text()
    assert content.count(old) == 1, f"Expected one match in {path}: {old}"
    path.write_text(content.replace(old, new))

if kind == "iphone":
    plugin = root / "App/WatchLinkPlugin.swift"
    content = plugin.read_text()
    start = content.index("  @objc func send(_ call: CAPPluginCall) {")
    end = content.index("  public func session(", start)
    content = content[:start] + '''
  @objc func send(_ call: CAPPluginCall) {
    var arguments: [String: String] = [:]
    for key in ["code", "course", "workerUrl", "apiKey"] {
      arguments[key] = call.getString(key) ?? ""
    }
    guard let data = try? JSONSerialization.data(withJSONObject: arguments),
          let json = String(data: data, encoding: .utf8) else {
      call.reject("TEST_RECORD_FAILED")
      return
    }
    DispatchQueue.main.async {
      self.bridge?.webView?.evaluateJavaScript("window.__markerWatchSend = " + json) { _, error in
        if error != nil { call.reject("TEST_RECORD_FAILED") }
        else { call.reject("NOT_PAIRED") }
      }
    }
  }

''' + content[end:]
    plugin.write_text(content)
elif kind == "watch":
    store = root / "MarkerWatch/FollowStore.swift"
    replace(store, 'worker.hasPrefix("https://")',
            '(worker.hasPrefix("https://") || worker.hasPrefix("http://127.0.0.1:"))')
    replace(store, '    if demo { loadDemo(); return }', '''
    let arguments = ProcessInfo.processInfo.arguments
    if let index = arguments.firstIndex(of: "-markerFollow"), index + 1 < arguments.count {
      Shared.saveLink(nil)
      Shared.defaults.removeObject(forKey: "refreshToken")
      Task { @MainActor in
        if let error = await self.follow(code: arguments[index + 1]) {
          self.message = error
        }
      }
      return
    }
    if demo { loadDemo(); return }''')
    network = root / "Shared/FollowNet.swift"
    for old, new in [
        ("https://securetoken.googleapis.com", "http://127.0.0.1:9099/securetoken.googleapis.com"),
        ("https://identitytoolkit.googleapis.com", "http://127.0.0.1:9099/identitytoolkit.googleapis.com"),
        ("https://firestore.googleapis.com/v1/projects/scorecard-f41b8", "http://127.0.0.1:8080/v1/projects/demo-scorecard"),
        ('w.hasPrefix("https://")', '(w.hasPrefix("https://") || w.hasPrefix("http://127.0.0.1:"))'),
        ('static let webKey = "AIzaSyA5qWtnz3QHco5YSAlHb7TXmCNg1kUdVhA"', 'static let webKey = "fake-api-key"'),
    ]:
        replace(network, old, new)
    info = root / "MarkerWatch/Info.plist"
    settings = plistlib.loads(info.read_bytes())
    settings["NSAppTransportSecurity"] = {"NSAllowsLocalNetworking": True}
    info.write_bytes(plistlib.dumps(settings))
else:
    raise ValueError(f"Unknown test copy: {kind}")
