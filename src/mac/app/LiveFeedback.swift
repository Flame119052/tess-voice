// Sample-driven updates for the two recording surfaces. One instance belongs
// to one Take. The only clock here is the amount of audio already captured.
struct LiveFeedback {
    private var lastMeter: Int?
    private var second = 0
    private var revision = 0
    private(set) var words = ""
    private var rendered = ""

    mutating func tick(samples: Int, metering: Bool) -> (clock: Bool, meter: Bool) {
        let next = samples / 16_000
        let changed = next != second
        second = next
        // At most 25 redraws per second, even for tiny device buffers.
        let draw = metering && samples - (lastMeter ?? -640) >= 640
        if draw { lastMeter = samples }
        return (changed, draw)
    }

    mutating func resume() { lastMeter = nil }

    mutating func revise(_ text: String, revision incoming: Int? = nil) -> Bool {
        if let incoming {
            guard incoming > revision else { return false }
            // A newer explicit revision can retract all tentative words.
            // An unnumbered status update has no authority to do that.
            revision = incoming
        } else if text.isEmpty { return false }
        guard words != text else { return false }
        words = text
        return true
    }

    mutating func pendingText(visible: Bool) -> String? {
        guard visible, rendered != words else { return nil }
        rendered = words
        return words
    }
}

// Stop closes the input gate immediately. Once the final packet has been
// enqueued, recognition and device shutdown can finish in either order.
// Hold a fast result until the device has actually stopped.
@MainActor final class InputShutdown {
    private(set) var closing = false
    private var cancelled = false
    private var pending: (() -> Void)?

    func begin() { closing = true }

    func afterStop(_ work: @escaping () -> Void) {
        guard !cancelled else { return }
        if closing { pending = work }
        else { work() }
    }

    func stopped() {
        closing = false
        let work = pending
        pending = nil
        work?()
    }

    func cancel() {
        cancelled = true
        closing = false
        pending = nil
    }
}
