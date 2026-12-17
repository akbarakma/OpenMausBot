import SwiftUI
import UIKit

/// The soft keyboard's way into a remote page. The field stays empty: typed
/// text is handed on and cleared, Backspace arrives through `deleteBackward`
/// (which UIKit calls on an empty field too, and repeats while held), and
/// Return arrives as Enter without closing the keyboard.
struct RemoteKeyboardField: UIViewRepresentable {
    @Binding var focused: Bool
    let enabled: Bool
    let onText: (String) -> Void
    let onKey: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> KeyField {
        let field = KeyField()
        field.delegate = context.coordinator
        field.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .editingChanged)
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        // A curly quote or a long dash breaks passwords and code typed into the page.
        field.smartQuotesType = .no
        field.smartDashesType = .no
        field.smartInsertDeleteType = .no
        field.inlinePredictionType = .no
        field.returnKeyType = .default
        field.tintColor = .clear
        field.textColor = .clear
        field.accessibilityLabel = "Keyboard for the browser"
        return field
    }

    func updateUIView(_ field: KeyField, context: Context) {
        context.coordinator.parent = self
        field.isEnabled = enabled
        field.onBackspace = { context.coordinator.parent.onKey("Backspace") }
        if focused, !field.isFirstResponder {
            DispatchQueue.main.async { field.becomeFirstResponder() }
        } else if !focused, field.isFirstResponder {
            field.resignFirstResponder()
        }
    }

    final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: RemoteKeyboardField

        init(_ parent: RemoteKeyboardField) { self.parent = parent }

        @objc func changed(_ field: UITextField) {
            guard let text = field.text, !text.isEmpty else { return }
            field.text = ""
            parent.onText(text)
        }

        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            parent.onKey("Enter")
            return false
        }

        func textFieldDidEndEditing(_ textField: UITextField) {
            if parent.focused { parent.focused = false }
        }
    }

    final class KeyField: UITextField {
        var onBackspace: () -> Void = {}

        override func deleteBackward() {
            onBackspace()
        }
    }
}
