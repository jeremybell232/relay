// The UI-test bundle needs an app to belong to; this one is never opened. The probe
// reads whichever app is in front instead.
import SwiftUI

@main
struct HostApp: App {
  var body: some Scene { WindowGroup { Text("relay probe") } }
}
