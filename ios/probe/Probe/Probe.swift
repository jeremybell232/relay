// Reads the element tree of the app in front on this simulator, for relay's snapshots.
//
// relay (`relay.mjs sim`) starts it once per simulator with `xcodebuild
// test-without-building`, passing RELAY_DIR, a folder on the Mac. It stays running and
// answers requests there, so a snap waits well under a second instead of the ~20 s an
// xcodebuild run takes:
//   req-<id>.json   { bundles: [...] }  running apps' bundle ids (from launchctl); the
//                   one in the foreground is read, or the home screen if none is
//   res-<id>.json   { bundle, screen: {w, h}, tree } or { error }
//                   With { full: true, image: "<path>" } it scrolls the app's main list
//                   to the end a step at a time, stitches the screens into one tall PNG
//                   at <path>, answers { ..., screen: {w, h: full height}, steps }, and
//                   scrolls back to where it was.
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
          let bundles = body["bundles"] as? [String] ?? []
          if body["full"] as? Bool == true, let file = body["image"] as? String {
            answer = try readFull(bundles: bundles, imagePath: file)
          } else {
            answer = try read(bundles: bundles)
          }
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
    let (bundle, app) = frontApp(bundles)
    let snapshot = try app.snapshot()
    let screen = XCUIScreen.main.screenshot().image.size
    return ["bundle": bundle, "screen": ["w": screen.width, "h": screen.height], "tree": node(snapshot)]
  }

  private func frontApp(_ bundles: [String]) -> (String, XCUIApplication) {
    for id in bundles where XCUIApplication(bundleIdentifier: id).state == .runningForeground {
      return (id, XCUIApplication(bundleIdentifier: id))
    }
    return ("com.apple.springboard", XCUIApplication(bundleIdentifier: "com.apple.springboard"))
  }

  // ---------------------------------------------------------------- full page

  private struct Flat {
    let type: String
    let label: String
    let frame: CGRect
    let node: [String: Any]
    var key: String { "\(type)|\(label)|\(Int(frame.width))x\(Int(frame.height))" }
  }

  private func flatten(_ n: [String: Any], into out: inout [Flat]) {
    let f = (n["frame"] as? [Double]) ?? [0, 0, 0, 0]
    var copy = n
    copy.removeValue(forKey: "children")
    out.append(Flat(type: n["type"] as? String ?? "other", label: (n["label"] as? String) ?? (n["id"] as? String) ?? "",
                    frame: CGRect(x: f[0], y: f[1], width: f[2], height: f[3]), node: copy))
    for c in (n["children"] as? [[String: Any]]) ?? [] { flatten(c, into: &out) }
  }

  // How far the content moved up between two reads, from labelled elements found in
  // both (the most common shift wins), and which elements stayed put.
  private func shift(from a: [Flat], to b: [Flat], within area: CGRect) -> (CGFloat, Set<String>) {
    var counts: [Int: Int] = [:]
    var still = Set<String>()
    var byKey: [String: [Flat]] = [:]
    for e in b where !e.label.isEmpty { byKey[e.key, default: []].append(e) }
    for e in a where !e.label.isEmpty && area.intersects(e.frame) {
      guard let twins = byKey[e.key], twins.count == 1, let t = twins.first, abs(t.frame.minX - e.frame.minX) < 1 else { continue }
      let d = Int((e.frame.minY - t.frame.minY).rounded())
      if d == 0 { still.insert(e.key) } else { counts[d, default: 0] += 1 }
    }
    let best = counts.filter { $0.key > 0 }.max { $0.value < $1.value || ($0.value == $1.value && $0.key < $1.key) }
    return (CGFloat(best?.key ?? 0), still)
  }

  private func readFull(bundles: [String], imagePath: String) throws -> [String: Any] {
    let (bundle, app) = frontApp(bundles)
    let first = try app.snapshot()
    let root = node(first)
    var flat: [Flat] = []
    flatten(root, into: &flat)
    let screenImage = XCUIScreen.main.screenshot().image
    let size = screenImage.size

    // The list to scroll: the biggest scrollable element, else the middle of the screen.
    let scrollTypes: Set<String> = ["scrollView", "table", "collectionView", "webView"]
    let area = flat.filter { scrollTypes.contains($0.type) && $0.frame.width > size.width * 0.5 }
      .max { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }?.frame
      ?? CGRect(x: 0, y: size.height * 0.15, width: size.width, height: size.height * 0.7)
    let visible = area.intersection(CGRect(origin: .zero, size: size))

    var shots: [(image: UIImage, flat: [Flat], moved: CGFloat)] = [(screenImage, flat, 0)]
    var still = Set<String>()
    let drag = visible.height * 0.55
    let x = visible.midX
    for _ in 0..<24 {
      let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: visible.minY + visible.height * 0.8))
      let to = from.withOffset(CGVector(dx: 0, dy: -drag))
      from.press(forDuration: 0.05, thenDragTo: to, withVelocity: XCUIGestureVelocity(600), thenHoldForDuration: 0.25)
      Thread.sleep(forTimeInterval: 0.25)
      var next: [Flat] = []
      flatten(node(try app.snapshot()), into: &next)
      let (moved, unmoved) = shift(from: shots.last!.flat, to: next, within: visible)
      if moved < 1 { break } // the end of the list
      still.formUnion(unmoved)
      shots.append((XCUIScreen.main.screenshot().image, next, moved))
    }
    let total = shots.reduce(0) { $0 + $1.moved }

    // Scroll back to where it was.
    var back = total
    while back > 1 {
      let step = min(drag, back)
      let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: visible.minY + visible.height * 0.2))
      from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: step)), withVelocity: XCUIGestureVelocity(600), thenHoldForDuration: 0.25)
      back -= step
    }

    // Where new content shows: the list's visible bottom, above anything fixed that
    // overlaps it there (a tab bar, a floating search field).
    var cut = visible.maxY
    for e in flat where still.contains(e.key) && e.frame.intersects(visible) && e.frame.minY > visible.midY && e.frame.height < visible.height * 0.3 {
      // Glass bars draw their edge and shadow a little above their frame.
      cut = min(cut, e.frame.minY - 16)
    }

    let fullHeight = size.height + total
    let renderer = UIGraphicsImageRenderer(size: CGSize(width: size.width, height: fullHeight), format: {
      let f = UIGraphicsImageRendererFormat()
      f.scale = screenImage.scale
      f.opaque = true
      return f
    }())
    var elements: [[String: Any]] = []
    let place = { (e: Flat, dy: CGFloat) in
      var n = e.node
      n["frame"] = [Double(e.frame.minX), Double(e.frame.minY + dy), Double(e.frame.width), Double(e.frame.height)]
      elements.append(n)
    }
    let png = renderer.pngData { ctx in
      let draw = { (img: UIImage, src: CGRect, y: CGFloat) in
        guard src.height > 0 else { return }
        ctx.cgContext.saveGState()
        ctx.cgContext.clip(to: CGRect(x: 0, y: y, width: size.width, height: src.height))
        img.draw(at: CGPoint(x: 0, y: y - src.minY))
        ctx.cgContext.restoreGState()
      }
      // The first screen down to the cut, then each step's newly shown strip, then the
      // last screen's fixed bottom (tab bar, home indicator).
      draw(shots[0].image, CGRect(x: 0, y: 0, width: size.width, height: cut), 0)
      for e in shots[0].flat where e.frame.minY < cut && !(still.contains(e.key) && e.frame.minY >= visible.midY) { place(e, 0) }
      var offset: CGFloat = 0
      for shot in shots.dropFirst() {
        draw(shot.image, CGRect(x: 0, y: cut - shot.moved, width: size.width, height: shot.moved), cut + offset)
        let newTop = cut - shot.moved
        offset += shot.moved
        for e in shot.flat where !still.contains(e.key) && e.frame.minY >= newTop && e.frame.minY < cut && !CONTAINERS.contains(e.type) {
          place(e, offset)
        }
      }
      let last = shots.last!
      draw(last.image, CGRect(x: 0, y: cut, width: size.width, height: size.height - cut), cut + total)
      for e in last.flat where e.frame.minY >= cut && still.contains(e.key) { place(e, total) }
    }
    try png.write(to: URL(fileURLWithPath: imagePath))
    let tree: [String: Any] = ["type": "application", "label": root["label"] ?? "", "frame": [0, 0, Double(size.width), Double(fullHeight)], "children": elements]
    return ["bundle": bundle, "screen": ["w": size.width, "h": fullHeight], "tree": tree, "steps": shots.count, "image": imagePath]
  }

  private let CONTAINERS: Set<String> = ["application", "window", "other", "group"]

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
