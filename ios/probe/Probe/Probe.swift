// Reads the element tree of the app in front on this simulator, for relay's snapshots.
//
// relay (`relay.mjs sim`) starts it once per simulator with `xcodebuild
// test-without-building`, passing RELAY_DIR, a folder on the Mac. It stays running and
// answers requests there, so a snap waits well under a second instead of the ~20 s an
// xcodebuild run takes:
//   req-<id>.json   { bundles: [...] }  running apps' bundle ids (from launchctl); the
//                   one in the foreground is read, or the home screen if none is
//   res-<id>.json   { bundle, screen: {w, h}, tree } or { error }
//   alive           touched while it waits; `stop` (a file) ends it
// It ends by itself after 20 minutes without a request. Frames are in points, the
// screenshot's pixels divided by its scale.
import XCTest

final class Probe: XCTestCase {
  func testServe() throws {
    let env = ProcessInfo.processInfo.environment
    guard let path = env["RELAY_DIR"], !path.isEmpty else { throw XCTSkip("RELAY_DIR not set") }
    let dir = URL(fileURLWithPath: path)
    let fm = FileManager.default
    let idle: TimeInterval = 20 * 60
    var last = Date()

    while Date().timeIntervalSince(last) < idle {
      try? Date().timeIntervalSince1970.description.write(to: dir.appendingPathComponent("alive"), atomically: true, encoding: .utf8)
      if fm.fileExists(atPath: dir.appendingPathComponent("stop").path) { break }
      let names = (try? fm.contentsOfDirectory(atPath: path)) ?? []
      for name in names where name.hasPrefix("req-") && name.hasSuffix(".json") {
        let req = dir.appendingPathComponent(name)
        let id = String(name.dropFirst(4).dropLast(5))
        let body = (try? Data(contentsOf: req)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        try? fm.removeItem(at: req)
        let answer: [String: Any]
        do {
          answer = try read(bundles: body["bundles"] as? [String] ?? [])
        } catch {
          answer = ["error": "\(error)"]
        }
        let tmp = dir.appendingPathComponent("res-\(id).tmp")
        if let data = try? JSONSerialization.data(withJSONObject: answer), (try? data.write(to: tmp)) != nil {
          try? fm.moveItem(at: tmp, to: dir.appendingPathComponent("res-\(id).json"))
        }
        last = Date()
      }
      Thread.sleep(forTimeInterval: 0.1)
    }
  }

  private func read(bundles: [String]) throws -> [String: Any] {
    var bundle = "com.apple.springboard"
    for id in bundles where XCUIApplication(bundleIdentifier: id).state == .runningForeground {
      bundle = id
      break
    }
    let snapshot = try XCUIApplication(bundleIdentifier: bundle).snapshot()
    let screen = XCUIScreen.main.screenshot().image.size
    return ["bundle": bundle, "screen": ["w": screen.width, "h": screen.height], "tree": node(snapshot)]
  }

  private func node(_ s: XCUIElementSnapshot) -> [String: Any] {
    var n: [String: Any] = [
      "type": typeName(s.elementType),
      "frame": [s.frame.origin.x, s.frame.origin.y, s.frame.size.width, s.frame.size.height].map { Double($0) },
    ]
    if !s.label.isEmpty { n["label"] = s.label }
    if !s.identifier.isEmpty { n["id"] = s.identifier }
    if !s.title.isEmpty { n["title"] = s.title }
    if let v = s.value as? String, !v.isEmpty { n["value"] = v }
    if !s.isEnabled { n["disabled"] = true }
    if s.isSelected { n["selected"] = true }
    let kids = s.children.map(node)
    if !kids.isEmpty { n["children"] = kids }
    return n
  }

  private func typeName(_ t: XCUIElement.ElementType) -> String {
    switch t {
    case .application: return "application"
    case .window: return "window"
    case .other: return "other"
    case .group: return "group"
    case .button: return "button"
    case .staticText: return "text"
    case .textField: return "textField"
    case .secureTextField: return "secureTextField"
    case .textView: return "textView"
    case .image: return "image"
    case .icon: return "icon"
    case .cell: return "cell"
    case .table: return "table"
    case .collectionView: return "collectionView"
    case .scrollView: return "scrollView"
    case .navigationBar: return "navigationBar"
    case .tabBar: return "tabBar"
    case .toolbar: return "toolbar"
    case .switch: return "switch"
    case .toggle: return "toggle"
    case .slider: return "slider"
    case .searchField: return "searchField"
    case .segmentedControl: return "segmentedControl"
    case .link: return "link"
    case .alert: return "alert"
    case .sheet: return "sheet"
    case .webView: return "webView"
    case .map: return "map"
    case .picker: return "picker"
    case .pageIndicator: return "pageIndicator"
    case .progressIndicator: return "progressIndicator"
    case .activityIndicator: return "activityIndicator"
    case .menu: return "menu"
    case .menuItem: return "menuItem"
    case .key: return "key"
    case .keyboard: return "keyboard"
    case .statusBar: return "statusBar"
    default: return "other"
    }
  }
}
