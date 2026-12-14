import Cocoa
import SafariServices

let extensionBundleIdentifier = "local.ytadblock.extension"

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var window: NSWindow!
    private let statusLabel = NSTextField(wrappingLabelWithString: "Verificando o estado da extensão…")

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenu()
        buildWindow()
        refreshState()
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        refreshState()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    private func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem()
        main.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Sair do YT AdBlock", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        NSApp.mainMenu = main
    }

    private func buildWindow() {
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 440, height: 300),
            styleMask: [.titled, .closable, .miniaturizable],
            backing: .buffered, defer: false)
        window.title = "YT AdBlock"
        window.center()

        let icon = NSImageView(image: NSApp.applicationIconImage)
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.widthAnchor.constraint(equalToConstant: 96).isActive = true
        icon.heightAnchor.constraint(equalToConstant: 96).isActive = true

        let title = NSTextField(labelWithString: "YT AdBlock para Safari")
        title.font = .systemFont(ofSize: 20, weight: .semibold)

        let info = NSTextField(wrappingLabelWithString:
            "Bloqueia anúncios em vídeos do YouTube. Ative a extensão em Safari ▸ Ajustes ▸ Extensões.\n\nVocê pode fechar este app: a extensão continua funcionando no Safari.")
        info.alignment = .center
        info.textColor = .secondaryLabelColor
        info.preferredMaxLayoutWidth = 380

        statusLabel.alignment = .center
        statusLabel.preferredMaxLayoutWidth = 380

        let button = NSButton(title: "Abrir Ajustes de Extensões do Safari", target: self, action: #selector(openSafariSettings))
        button.bezelStyle = .rounded
        button.keyEquivalent = "\r"

        let stack = NSStackView(views: [icon, title, info, statusLabel, button])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 10
        stack.edgeInsets = NSEdgeInsets(top: 24, left: 24, bottom: 24, right: 24)
        window.contentView = stack
        window.makeKeyAndOrderFront(nil)
    }

    private func refreshState() {
        SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: extensionBundleIdentifier) { state, error in
            let text: String
            if let state {
                text = state.isEnabled ? "✅ A extensão está ativada no Safari." : "⚠️ A extensão está desativada no Safari."
            } else {
                text = "⚠️ O Safari ainda não encontrou a extensão. Ative Desenvolvedor ▸ \"Permitir Extensões Sem Assinatura\" e tente de novo."
                if let error { NSLog("YT AdBlock: %@", error.localizedDescription) }
            }
            DispatchQueue.main.async { self.statusLabel.stringValue = text }
        }
    }

    @objc private func openSafariSettings() {
        SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionBundleIdentifier) { error in
            if let error { NSLog("YT AdBlock: %@", error.localizedDescription) }
            // O app não precisa ficar aberto: o Safari carrega a extensão sozinho.
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    app.run()
}
