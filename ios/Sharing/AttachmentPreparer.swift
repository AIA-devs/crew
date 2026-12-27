import ImageIO
import UIKit
import UniformTypeIdentifiers
import CrewKit

struct PreparedFile: Sendable {
    var data: Data
    var name: String
    var mime: String
    var preview: Data?
}

enum AttachmentPreparer {
    static func mime(for type: UTType?, name: String) -> String {
        if let mime = type?.preferredMIMEType {
            return mime.lowercased()
        }
        let ext: String = (name as NSString).pathExtension
        if !ext.isEmpty, let guessed = UTType(filenameExtension: ext)?.preferredMIMEType {
            return guessed.lowercased()
        }
        if let audio = AudioFiles.mime(forName: name) {
            return audio
        }
        if let video = VideoFiles.mime(forName: name) {
            return video
        }
        return "application/octet-stream"
    }

    static func isImage(_ mime: String) -> Bool {
        mime.lowercased().hasPrefix("image/")
    }

    static func shrink(data: Data, name: String, mime: String) -> PreparedFile {
        let original = PreparedFile(data: data, name: name, mime: mime, preview: nil)
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let shrunk = shrink(source, bytes: data.count, name: name, mime: mime) else {
            return original
        }
        return shrunk
    }

    static func shrink(_ source: CGImageSource, bytes: Int, name: String, mime: String) -> PreparedFile? {
        guard let plan = imagePlan(source, bytes: bytes, name: name, mime: mime) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: max(plan.width, plan.height),
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            return nil
        }
        return encoded(image, plan: plan)
    }

    static func imagePlan(_ source: CGImageSource, bytes: Int, name: String, mime: String) -> ImagePlan? {
        guard let size = pixels(source) else { return nil }
        let plan: ImagePlan = ImageShrink.plan(mime: mime, name: name, width: size.width, height: size.height, bytes: bytes)
        return plan.format == .original ? nil : plan
    }

    static func encoded(_ image: CGImage, plan first: ImagePlan) -> PreparedFile? {
        var plan: ImagePlan = first
        var best: PreparedFile? = nil
        for _ in 0..<6 {
            guard let encoded = encode(image, plan: plan) else { break }
            best = PreparedFile(data: encoded, name: plan.name, mime: plan.mime, preview: nil)
            guard let next = ImageShrink.next(after: plan, encodedBytes: encoded.count) else { break }
            plan = next
        }
        return best
    }

    static func pixels(_ source: CGImageSource) -> (width: Int, height: Int)? {
        guard let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
              let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue else {
            return nil
        }
        return (width, height)
    }

    static func encode(_ image: CGImage, plan: ImagePlan) -> Data? {
        let picture = UIImage(cgImage: image)
        switch plan.format {
        case .png:
            return picture.pngData()
        case .jpeg:
            let size = CGSize(width: image.width, height: image.height)
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            format.opaque = true
            let renderer = UIGraphicsImageRenderer(size: size, format: format)
            return renderer.jpegData(withCompressionQuality: CGFloat(plan.quality)) { (context: UIGraphicsImageRendererContext) in
                UIColor.white.setFill()
                context.fill(CGRect(origin: .zero, size: size))
                picture.draw(in: CGRect(origin: .zero, size: size))
            }
        case .original:
            return nil
        }
    }
}
