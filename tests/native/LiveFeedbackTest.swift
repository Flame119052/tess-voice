// No AppKit, AVFoundation, input monitoring or audio hardware.
// swiftc -parse-as-library src/mac/app/LiveFeedback.swift tests/native/LiveFeedbackTest.swift -o /tmp/check-feedback
@main struct LiveFeedbackTest {
    @MainActor static func main() {
        var meter = LiveFeedback()
        let first = meter.tick(samples:320,metering:true)
        precondition(first.meter && !first.clock)
        precondition(!meter.tick(samples:640,metering:true).meter)
        precondition(meter.tick(samples:960,metering:true).meter)
        precondition(!meter.tick(samples:15_999,metering:false).meter)
        precondition(meter.tick(samples:16_000,metering:false).clock)
        precondition(!meter.tick(samples:16_001,metering:false).clock)
        meter.resume()
        precondition(meter.tick(samples:16_002,metering:true).meter)

        var progress = LiveFeedback()
        var clocks = 0, draws = 0
        for index in 1...160_000 {
            let tick = progress.tick(samples:index,metering:true)
            if tick.clock { clocks += 1 }
            if tick.meter { draws += 1 }
        }
        precondition(clocks == 10 && draws == 250)

        var draft = LiveFeedback()
        precondition(draft.revise("Hello",revision:1))
        precondition(!draft.revise("Hello",revision:3))
        precondition(!draft.revise("Late",revision:2))
        precondition(draft.pendingText(visible:false) == nil)
        precondition(draft.revise("Hello, 東京 👩🏾‍💻",revision:4))
        precondition(draft.pendingText(visible:true) == "Hello, 東京 👩🏾‍💻")
        precondition(draft.pendingText(visible:true) == nil)
        precondition(!draft.revise(""))
        precondition(draft.revise("",revision:6))
        precondition(!draft.revise("Superseded",revision:5))
        precondition(draft.pendingText(visible:true) == "")
        precondition(draft.revise("Final words."))
        precondition(draft.pendingText(visible:true) == "Final words.")

        var deliveries = 0
        let firstDevice = InputShutdown()
        firstDevice.begin()
        firstDevice.stopped()
        firstDevice.afterStop { deliveries += 1 }
        precondition(deliveries == 1)
        let firstResult = InputShutdown()
        firstResult.begin()
        firstResult.afterStop { deliveries += 1 }
        precondition(deliveries == 1)
        firstResult.stopped()
        firstResult.stopped()
        precondition(deliveries == 2)
        let cancelled = InputShutdown()
        cancelled.begin()
        cancelled.afterStop { deliveries += 1 }
        cancelled.cancel()
        cancelled.stopped()
        cancelled.afterStop { deliveries += 1 }
        precondition(deliveries == 2)

        print("Native meter, clock, provisional text, visibility, Stop ordering and cancellation passed.")
    }
}
