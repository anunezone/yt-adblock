import Foundation
import SafariServices

/// Ponto de entrada nativo da extensão.
///
/// Recebe as mensagens de diagnóstico que a extensão envia (browser.runtime.sendNativeMessage)
/// e grava uma linha JSON por mensagem em
/// ~/Library/Containers/local.ytadblock.extension/Data/Library/Application Support/diagnostics.jsonl
/// — assim dá para entender o que acontece dentro do Safari sem abrir o Web Inspector.
@objc(SafariWebExtensionHandler)
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    private static let maxBytes = 2 * 1024 * 1024   // acima disso, começa um arquivo novo
    /// O Safari pode chamar beginRequest em várias threads ao mesmo tempo: as gravações passam
    /// por uma fila serial para as linhas não se misturarem nem a rotação correr em paralelo.
    private static let queue = DispatchQueue(label: "local.ytadblock.diagnostics")

    func beginRequest(with context: NSExtensionContext) {
        let item = context.inputItems.first as? NSExtensionItem
        let message = item?.userInfo?[SFExtensionMessageKey]
        if let message, JSONSerialization.isValidJSONObject(message) {
            Self.queue.sync { Self.append(message) }
        }
        let response = NSExtensionItem()
        response.userInfo = [SFExtensionMessageKey: ["ok": true]]
        context.completeRequest(returningItems: [response], completionHandler: nil)
    }

    private static func append(_ message: Any) {
        let fm = FileManager.default
        guard let dir = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return }
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent("diagnostics.jsonl")

        if let size = (try? fm.attributesOfItem(atPath: file.path))?[.size] as? Int, size > maxBytes {
            let old = dir.appendingPathComponent("diagnostics.old.jsonl")
            try? fm.removeItem(at: old)
            try? fm.moveItem(at: file, to: old)
        }

        var entry: [String: Any] = ["at": ISO8601DateFormatter().string(from: Date())]
        if let dict = message as? [String: Any] { entry.merge(dict) { _, new in new } } else { entry["message"] = message }
        guard var line = try? JSONSerialization.data(withJSONObject: entry, options: [.sortedKeys]) else { return }
        line.append(0x0A)

        if let handle = try? FileHandle(forWritingTo: file) {
            defer { try? handle.close() }
            _ = try? handle.seekToEnd()
            try? handle.write(contentsOf: line)
        } else {
            try? line.write(to: file)
        }
    }
}
