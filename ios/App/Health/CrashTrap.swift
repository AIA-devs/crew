import Foundation
import Darwin
import CrewKit

enum CrashTrap {
    nonisolated(unsafe) static var fd: Int32 = -1
    nonisolated(unsafe) static var capacity: Int = 0
    nonisolated(unsafe) static var words: UnsafeMutablePointer<UInt64> = UnsafeMutablePointer<UInt64>.allocate(capacity: 3 + CrashMark.frameLimit)
    nonisolated(unsafe) static var previous: UnsafeMutablePointer<sigaction> = UnsafeMutablePointer<sigaction>.allocate(capacity: 32)
    nonisolated(unsafe) static var exceptionPath: String = ""
    nonisolated(unsafe) static var installed: Bool = false
    static let signals: [Int32] = [SIGABRT, SIGBUS, SIGFPE, SIGILL, SIGSEGV, SIGTRAP, SIGSYS, SIGTERM]

    static func install(markPath: String, exceptionPath: String) {
        guard !installed else { return }
        installed = true
        self.exceptionPath = exceptionPath
        _ = StackSampler.codeMask
        words.initialize(repeating: 0, count: 3 + CrashMark.frameLimit)
        capacity = CrashMark.frameLimit
        previous.initialize(repeating: sigaction(), count: 32)
        fd = open(markPath, O_WRONLY | O_CREAT | O_TRUNC, 0o600)
        let size: Int = 65536
        let stack: UnsafeMutableRawPointer = UnsafeMutableRawPointer.allocate(byteCount: size, alignment: 16)
        var alternate: stack_t = stack_t()
        alternate.ss_sp = stack
        alternate.ss_size = .init(size)
        alternate.ss_flags = 0
        sigaltstack(&alternate, nil)
        for signal in signals {
            var action: sigaction = sigaction()
            action.__sigaction_u.__sa_sigaction = crewSignalHandler
            action.sa_flags = SA_SIGINFO | SA_ONSTACK
            sigemptyset(&action.sa_mask)
            sigaction(signal, &action, previous.advanced(by: Int(signal)))
        }
        NSSetUncaughtExceptionHandler(crewExceptionHandler)
    }
}

private func crewSignalHandler(_ signal: Int32, _ info: UnsafeMutablePointer<__siginfo>?, _ context: UnsafeMutableRawPointer?) {
    let fd: Int32 = CrashTrap.fd
    if fd >= 0 {
        let out: UnsafeMutablePointer<UInt64> = CrashTrap.words
        var count: Int = 0
        if signal != SIGTERM, let context {
            let ucontext: UnsafeMutablePointer<ucontext_t> = context.assumingMemoryBound(to: ucontext_t.self)
            if let machine = ucontext.pointee.uc_mcontext {
                #if arch(arm64)
                let state: arm_thread_state64_t = machine.pointee.__ss
                count = StackSampler.walk(pc: state.__pc, lr: state.__lr, fp: state.__fp, into: out.advanced(by: 3), capacity: CrashTrap.capacity)
                #elseif arch(x86_64)
                let state: x86_thread_state64_t = machine.pointee.__ss
                count = StackSampler.walk(pc: state.__rip, lr: 0, fp: state.__rbp, into: out.advanced(by: 3), capacity: CrashTrap.capacity)
                #endif
            }
        }
        out[0] = 0x4352_4557_4352_5348
        out[1] = UInt64(signal)
        out[2] = UInt64(count)
        _ = pwrite(fd, out, (3 + count) * 8, 0)
    }
    _ = sigaction(signal, CrashTrap.previous.advanced(by: Int(signal)), nil)
    _ = raise(signal)
}

private func crewExceptionHandler(_ exception: NSException) {
    let text: String = "\(exception.name.rawValue): \(exception.reason ?? "")"
    let line: String = String(text.replacingOccurrences(of: "\n", with: " ").prefix(600))
    try? line.write(toFile: CrashTrap.exceptionPath, atomically: false, encoding: .utf8)
}
