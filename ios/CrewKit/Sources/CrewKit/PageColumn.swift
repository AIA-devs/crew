import Foundation

public struct PageColumn: Sendable {
    public struct Page: Hashable, Sendable {
        public var box: CGRect
        public var rotation: Int

        public init(box: CGRect, rotation: Int = 0) {
            self.box = box
            self.rotation = rotation
        }

        var turns: Int {
            ((rotation / 90) % 4 + 4) % 4
        }

        var shown: CGSize {
            turns % 2 == 0 ? box.size : CGSize(width: box.height, height: box.width)
        }

        func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            switch turns {
            case 1: return CGPoint(x: box.minX + y, y: box.minY + x)
            case 2: return CGPoint(x: box.maxX - x, y: box.minY + y)
            case 3: return CGPoint(x: box.maxX - y, y: box.maxY - x)
            default: return CGPoint(x: box.minX + x, y: box.maxY - y)
            }
        }
    }

    public struct Spot: Hashable, Sendable {
        public var page: Int
        public var point: CGPoint
    }

    private let pages: [Page]
    private let frames: [CGRect]
    private let ratio: CGFloat

    public init(pages: [Page], above: CGFloat, below: CGFloat, area: CGSize) {
        self.pages = pages
        let total: CGFloat = pages.reduce(0) { $0 + above + $1.shown.height + below }
        let ratio: CGFloat = total > 0 && area.height > 0 ? area.height / total : 1
        self.ratio = ratio
        var y: CGFloat = 0
        var frames: [CGRect] = []
        for page in pages {
            let size = page.shown
            frames.append(CGRect(x: (area.width / ratio - size.width) / 2, y: y + above, width: size.width, height: size.height))
            y += above + size.height + below
        }
        self.frames = frames
    }

    public func spot(at point: CGPoint) -> Spot? {
        guard !frames.isEmpty else { return nil }
        let x = point.x / ratio
        let y = point.y / ratio
        var low = 0
        var high = frames.count - 1
        while low < high {
            let middle = (low + high) / 2
            let edge = (frames[middle].maxY + frames[middle + 1].minY) / 2
            if y > edge { low = middle + 1 } else { high = middle }
        }
        let frame = frames[low]
        return Spot(page: low, point: pages[low].point(min(max(x - frame.minX, 0), frame.width), min(max(y - frame.minY, 0), frame.height)))
    }
}
