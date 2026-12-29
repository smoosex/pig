import PigStore
import SwiftUI

@main
struct PigIOSApp: App {
    @State private var store = BotStore()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView(store: store)
                .task {
                    await store.bootstrap()
                }
                .onChange(of: scenePhase) { _, next in
                    switch next {
                    case .active:
                        Task { await store.handleSceneDidBecomeActive() }
                    case .background:
                        store.handleSceneDidEnterBackground()
                    default:
                        break
                    }
                }
        }
    }
}
