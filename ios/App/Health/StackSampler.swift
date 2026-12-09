import Foundation
import Darwin
import MachO
import CrewKit

struct MainImage: Sendable {
    let base: UInt64
    let size: UInt64
    let uuid: String
    let name: String
}

struct ThreadUsage: Sendable {
    let usage: Double
    let time: Double
    let state: String
}

enum StackSampler {
    static let capacity: Int = 64
    #if arch(arm64)
    static let codeMask: UInt64 = 0x0000_000F_FFFF_FFFF
    #else
    static let codeMask: UInt64 = UInt64.max
    #endif

    static func read(_ address: UInt64) -> (UInt64, UInt64)? {
        guard address != 0, address & 0x7 == 0 else { return nil }
        var pair: (UInt64, UInt64) = (0, 0)
        var size: vm_size_t = 0
        let result: kern_return_t = withUnsafeMutablePointer(to: &pair) { (pointer: UnsafeMutablePointer<(UInt64, UInt64)>) -> kern_return_t in
            vm_read_overwrite(mach_task_self_, vm_address_t(address), vm_size_t(16), vm_address_t(UInt(bitPattern: pointer)), &size)
        }
        guard result == KERN_SUCCESS, size == 16 else { return nil }
        return pair
    }

    static func walk(pc: UInt64, lr: UInt64, fp: UInt64, into out: UnsafeMutablePointer<UInt64>, capacity: Int) -> Int {
        guard capacity > 0 else { return 0 }
        var count: Int = 0
        out[count] = pc & codeMask
        count += 1
        if lr != 0 && count < capacity {
            out[count] = lr & codeMask
            count += 1
        }
        var frame: UInt64 = fp
        while count < capacity {
            guard let record = read(frame) else { break }
            let address: UInt64 = record.1 & codeMask
            if address == 0 { break }
            out[count] = address
            count += 1
            if record.0 <= frame { break }
            frame = record.0
        }
        return count
    }

    static func sample(thread: thread_t, into out: UnsafeMutablePointer<UInt64>, capacity: Int) -> Int {
        guard thread != 0, thread != mach_thread_self_port() else { return 0 }
        guard thread_suspend(thread) == KERN_SUCCESS else { return 0 }
        defer { thread_resume(thread) }
        #if arch(arm64)
        var state: arm_thread_state64_t = arm_thread_state64_t()
        var count: mach_msg_type_number_t = mach_msg_type_number_t(MemoryLayout<arm_thread_state64_t>.size / MemoryLayout<natural_t>.size)
        let result: kern_return_t = withUnsafeMutablePointer(to: &state) { (pointer: UnsafeMutablePointer<arm_thread_state64_t>) -> kern_return_t in
            pointer.withMemoryRebound(to: natural_t.self, capacity: Int(count)) { (words: UnsafeMutablePointer<natural_t>) -> kern_return_t in
                thread_get_state(thread, thread_state_flavor_t(ARM_THREAD_STATE64), words, &count)
            }
        }
        guard result == KERN_SUCCESS else { return 0 }
        return walk(pc: state.__pc, lr: state.__lr, fp: state.__fp, into: out, capacity: capacity)
        #elseif arch(x86_64)
        var state: x86_thread_state64_t = x86_thread_state64_t()
        var count: mach_msg_type_number_t = mach_msg_type_number_t(MemoryLayout<x86_thread_state64_t>.size / MemoryLayout<natural_t>.size)
        let result: kern_return_t = withUnsafeMutablePointer(to: &state) { (pointer: UnsafeMutablePointer<x86_thread_state64_t>) -> kern_return_t in
            pointer.withMemoryRebound(to: natural_t.self, capacity: Int(count)) { (words: UnsafeMutablePointer<natural_t>) -> kern_return_t in
                thread_get_state(thread, thread_state_flavor_t(x86_THREAD_STATE64), words, &count)
            }
        }
        guard result == KERN_SUCCESS else { return 0 }
        return walk(pc: state.__rip, lr: 0, fp: state.__rbp, into: out, capacity: capacity)
        #else
        return 0
        #endif
    }

    private static func mach_thread_self_port() -> thread_t {
        pthread_mach_thread_np(pthread_self())
    }

    private typealias Demangler = @convention(c) (UnsafePointer<CChar>?, Int, UnsafeMutablePointer<CChar>?, UnsafeMutablePointer<Int>?, UInt32) -> UnsafeMutablePointer<CChar>?

    private static let demangler: Demangler? = {
        guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "swift_demangle") else { return nil }
        return unsafeBitCast(symbol, to: Demangler.self)
    }()

    private typealias CxxDemangler = @convention(c) (UnsafePointer<CChar>?, UnsafeMutablePointer<CChar>?, UnsafeMutablePointer<Int>?, UnsafeMutablePointer<Int32>?) -> UnsafeMutablePointer<CChar>?

    private static let cxxDemangler: CxxDemangler? = {
        guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "__cxa_demangle") else { return nil }
        return unsafeBitCast(symbol, to: CxxDemangler.self)
    }()

    static func demangle(_ name: String) -> String {
        if name.hasPrefix("_Z"), let cxxDemangler {
            return name.withCString { (pointer: UnsafePointer<CChar>) -> String in
                var status: Int32 = 0
                guard let result = cxxDemangler(pointer, nil, nil, &status), status == 0 else { return name }
                defer { free(result) }
                return String(cString: result)
            }
        }
        guard name.hasPrefix("$s") || name.hasPrefix("_$s") || name.hasPrefix("$S"), let demangler else { return name }
        return name.withCString { (pointer: UnsafePointer<CChar>) -> String in
            guard let result = demangler(pointer, strlen(pointer), nil, nil, 0) else { return name }
            defer { free(result) }
            return String(cString: result)
        }
    }

    static func describe(_ addresses: [UInt64], old: (base: UInt64, size: UInt64, uuid: String?)? = nil, resolve: Bool = true) -> [String] {
        let current: MainImage? = codeImage
        return addresses.enumerated().map { (index: Int, address: UInt64) -> String in
            var target: UInt64 = address
            if let old, address >= old.base, address < old.base &+ old.size {
                let offset: UInt64 = address &- old.base
                guard let current, let uuid = old.uuid, uuid == current.uuid else {
                    return AppDiagText.frame(index, image: current?.name ?? "Crew", offset: offset)
                }
                target = current.base &+ offset
            } else if !resolve {
                return "\(index) ? 0x\(String(address, radix: 16))"
            }
            let lookup: UInt64 = index == 0 || target == 0 ? target : target &- 1
            var info: Dl_info = Dl_info()
            guard let pointer = UnsafeRawPointer(bitPattern: UInt(lookup)), dladdr(pointer, &info) != 0 else {
                return "\(index) ? 0x\(String(address, radix: 16))"
            }
            let image: String = info.dli_fname.map { (path: UnsafePointer<CChar>) -> String in
                (String(cString: path) as NSString).lastPathComponent
            } ?? "?"
            let base: UInt64 = UInt64(UInt(bitPattern: info.dli_fbase))
            var symbol: String? = nil
            var delta: UInt64 = 0
            if let name = info.dli_sname, let start = info.dli_saddr {
                let distance: UInt64 = lookup &- UInt64(UInt(bitPattern: start))
                if distance < 65536 {
                    symbol = demangle(String(cString: name))
                    delta = distance
                }
            }
            return AppDiagText.frame(index, image: image, offset: target &- base, symbol: symbol, delta: delta)
        }
    }

    static let codeImage: MainImage? = image(at: #dsohandle)

    static func image(at header: UnsafeRawPointer) -> MainImage? {
        let top: mach_header_64 = header.load(as: mach_header_64.self)
        guard top.magic == UInt32(MH_MAGIC_64) else { return nil }
        var command: UnsafeRawPointer = header.advanced(by: MemoryLayout<mach_header_64>.size)
        var size: UInt64 = 0
        var uuid: String = ""
        for _ in 0..<top.ncmds {
            let load: load_command = command.load(as: load_command.self)
            if load.cmd == UInt32(LC_UUID) {
                let identifier: uuid_command = command.load(as: uuid_command.self)
                uuid = UUID(uuid: identifier.uuid).uuidString
            } else if load.cmd == UInt32(LC_SEGMENT_64) && size == 0 {
                let segment: segment_command_64 = command.load(as: segment_command_64.self)
                if segment.fileoff == 0 && segment.filesize > 0 {
                    size = segment.vmsize
                }
            }
            command = command.advanced(by: Int(load.cmdsize))
        }
        var info: Dl_info = Dl_info()
        var name: String = "Crew"
        if dladdr(header, &info) != 0, let path = info.dli_fname {
            name = (String(cString: path) as NSString).lastPathComponent
        }
        return MainImage(base: UInt64(UInt(bitPattern: header)), size: size, uuid: uuid, name: name)
    }

    static func footprint() -> UInt64? {
        var info: task_vm_info_data_t = task_vm_info_data_t()
        var count: mach_msg_type_number_t = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let result: kern_return_t = withUnsafeMutablePointer(to: &info) { (pointer: UnsafeMutablePointer<task_vm_info_data_t>) -> kern_return_t in
            pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { (words: UnsafeMutablePointer<integer_t>) -> kern_return_t in
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), words, &count)
            }
        }
        guard result == KERN_SUCCESS else { return nil }
        return info.phys_footprint
    }

    static func usage(_ thread: thread_t) -> ThreadUsage? {
        guard thread != 0 else { return nil }
        var info: thread_basic_info_data_t = thread_basic_info_data_t()
        var count: mach_msg_type_number_t = mach_msg_type_number_t(MemoryLayout<thread_basic_info_data_t>.size / MemoryLayout<natural_t>.size)
        let result: kern_return_t = withUnsafeMutablePointer(to: &info) { (pointer: UnsafeMutablePointer<thread_basic_info_data_t>) -> kern_return_t in
            pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { (words: UnsafeMutablePointer<integer_t>) -> kern_return_t in
                thread_info(thread, thread_flavor_t(THREAD_BASIC_INFO), words, &count)
            }
        }
        guard result == KERN_SUCCESS else { return nil }
        let time: Double = Double(info.user_time.seconds) + Double(info.user_time.microseconds) / 1_000_000 + Double(info.system_time.seconds) + Double(info.system_time.microseconds) / 1_000_000
        let state: String
        switch info.run_state {
        case TH_STATE_RUNNING: state = "running"
        case TH_STATE_STOPPED: state = "stopped"
        case TH_STATE_WAITING: state = "waiting"
        case TH_STATE_UNINTERRUPTIBLE: state = "uninterruptible"
        case TH_STATE_HALTED: state = "halted"
        default: state = "state \(info.run_state)"
        }
        return ThreadUsage(usage: Double(info.cpu_usage) / Double(TH_USAGE_SCALE), time: time, state: state)
    }

    static func bootTime() -> Double? {
        var value: timeval = timeval()
        var size: Int = MemoryLayout<timeval>.size
        guard sysctlbyname("kern.boottime", &value, &size, nil, 0) == 0 else { return nil }
        return Double(value.tv_sec) + Double(value.tv_usec) / 1_000_000
    }

    static func sysctlText(_ name: String) -> String? {
        var size: Int = 0
        guard sysctlbyname(name, nil, &size, nil, 0) == 0, size > 0 else { return nil }
        var bytes: [CChar] = [CChar](repeating: 0, count: size)
        guard sysctlbyname(name, &bytes, &size, nil, 0) == 0 else { return nil }
        return String(cString: bytes)
    }

    static func translated() -> Bool {
        var value: Int32 = 0
        var size: Int = MemoryLayout<Int32>.size
        guard sysctlbyname("sysctl.proc_translated", &value, &size, nil, 0) == 0 else { return false }
        return value == 1
    }
}
