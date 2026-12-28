import Foundation
import CoreAudio

// Owned only by the microphone queue. The HAL callback writes mono data into
// a fixed-size FIFO. No display, screen, window or video stream is requested.
final class MeetingAudio {
    static var supported:Bool {
        if #available(macOS 14.2, *) { return true }
        return false
    }
    private var tap = AudioObjectID(kAudioObjectUnknown)
    private var device = AudioObjectID(kAudioObjectUnknown)
    private var proc:AudioDeviceIOProcID?
    private var mixer:OpaquePointer?
    private var running = false
    static let help = "Mac audio is unavailable. Check System Audio Recording permission and the output device, or start a microphone-only meeting."

    func start() throws {
        guard #available(macOS 14.2, *) else { throw messageError("Mac audio requires macOS 14.2 or newer.") }
        let description = CATapDescription(monoGlobalTapButExcludeProcesses:[])
        description.name = "Tess Voice · Meeting recorder"
        description.isPrivate = true
        description.muteBehavior = .unmuted
        guard AudioHardwareCreateProcessTap(description,&tap) == noErr else { throw messageError(Self.help) }
        var format = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        var address = AudioObjectPropertyAddress(mSelector:kAudioTapPropertyFormat,
            mScope:kAudioObjectPropertyScopeGlobal,mElement:kAudioObjectPropertyElementMain)
        guard AudioObjectGetPropertyData(tap,&address,0,nil,&size,&format) == noErr,
              format.mFormatID == kAudioFormatLinearPCM,
              format.mFormatFlags & kAudioFormatFlagIsFloat != 0,
              format.mChannelsPerFrame == 1, format.mBitsPerChannel == 32,
              let fifo = TVMixNew(format.mSampleRate) else { throw messageError(Self.help) }
        mixer = fifo
        let config:[String:Any] = [
            kAudioAggregateDeviceNameKey:"Tess Voice meeting input",
            kAudioAggregateDeviceUIDKey:UUID().uuidString,
            kAudioAggregateDeviceIsPrivateKey:true,
            kAudioAggregateDeviceTapAutoStartKey:true,
            kAudioAggregateDeviceTapListKey:[[kAudioSubTapUIDKey:description.uuid.uuidString]]
        ]
        guard AudioHardwareCreateAggregateDevice(config as CFDictionary,&device) == noErr,
              TVMixAttach(fifo,device,&proc) == noErr else { throw messageError(Self.help) }
        try resume()
    }
    func resume() throws {
        guard let mixer, let proc, !running else { throw messageError(Self.help) }
        TVMixReset(mixer)
        guard AudioDeviceStart(device,proc) == noErr else { throw messageError(Self.help) }
        running = true
    }
    func enable() { if let mixer { TVMixEnable(mixer,true) } }
    func mix(_ block:inout Data) throws {
        guard let mixer, running else { throw messageError(Self.help) }
        let frames:Int32 = block.withUnsafeMutableBytes { raw in
            let values = raw.bindMemory(to:Float.self)
            return TVMixRead(mixer,values.baseAddress,UInt32(values.count),false)
        }
        if frames < 0 { throw messageError(Self.help) }
    }
    @discardableResult func pause()->Bool {
        if let mixer { TVMixEnable(mixer,false) }
        if running, let proc, AudioDeviceStop(device,proc) != noErr { return false }
        running = false
        return true
    }
    func drain(_ append:(Data)->Void) throws {
        guard let mixer else { return }
        while true {
            var tail = Data(count:4096)
            let frames:Int32 = tail.withUnsafeMutableBytes { raw in
                TVMixRead(mixer,raw.bindMemory(to:Float.self).baseAddress,1024,true)
            }
            if frames < 0 { throw messageError(Self.help) }
            if frames == 0 { return }
            tail.count = Int(frames)*4
            append(tail)
        }
    }
    func close() {
        pause()
        var detached = true
        if let proc {
            detached = AudioDeviceDestroyIOProcID(device,proc) == noErr
            self.proc = nil
        }
        if device != kAudioObjectUnknown {
            let removed = AudioHardwareDestroyAggregateDevice(device)
            detached = detached || removed == noErr
            device = AudioObjectID(kAudioObjectUnknown)
        }
        if #available(macOS 14.2, *), tap != kAudioObjectUnknown {
            AudioHardwareDestroyProcessTap(tap)
            tap = AudioObjectID(kAudioObjectUnknown)
        }
        // Never free a callback's storage while Core Audio could still own it.
        if detached, let mixer { TVMixFree(mixer) }
        mixer = nil
    }
    deinit { close() }
}
