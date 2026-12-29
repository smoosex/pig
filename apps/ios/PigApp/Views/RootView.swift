import PigStore
import SwiftUI

struct RootView: View {
    @Bindable var store: BotStore

    var body: some View {
        Group {
            if store.isDemoMode || store.activeHost != nil {
                BotChatView(store: store)
            } else {
                PairingView(store: store, isModal: false)
            }
        }
    }
}
