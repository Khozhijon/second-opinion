// Puts a garment photo on a plain white background, on a Mac, for free:
// macOS Vision lifts the foreground subject, which is then centred on white
// with some margin. Clothsy's guidance: single garments on a plain background
// give the best try-ons.
//   swiftc -O tools/cutout.swift -o cutout && ./cutout in.jpg out.jpg [maxSide]   (macOS 14+)
import AppKit
import CoreImage
import Vision

let args = CommandLine.arguments
guard args.count >= 3 else { print("usage: cutout in.jpg out.jpg [maxSide]"); exit(2) }
let maxSide = args.count > 3 ? CGFloat(Double(args[3]) ?? 1200) : 1200
let url = URL(fileURLWithPath: args[1])
guard let src = CIImage(contentsOf: url, options: [.applyOrientationProperty: true]) else { print("cannot read \(args[1])"); exit(1) }

let handler = VNImageRequestHandler(ciImage: src)
let req = VNGenerateForegroundInstanceMaskRequest()
try handler.perform([req])
guard let obs = req.results?.first, !obs.allInstances.isEmpty else { print("no subject found in \(args[1])"); exit(3) }
let masked = try obs.generateMaskedImage(ofInstances: obs.allInstances, from: handler, croppedToInstancesExtent: true)
let cut = CIImage(cvPixelBuffer: masked)

// Square-ish canvas with a 8% margin, white, subject centred.
let w = cut.extent.width, h = cut.extent.height
let side = (max(w, h) * 1.16).rounded(.up)
let placed = cut.transformed(by: CGAffineTransform(translationX: ((side - w) / 2 - cut.extent.minX).rounded(), y: ((side - h) / 2 - cut.extent.minY).rounded()))
let scale = min(1, maxSide / side)
let scaled = scale < 1 ? placed.transformed(by: CGAffineTransform(scaleX: scale, y: scale)) : placed
// Composite over an endless white plane, then crop to whole pixels: no
// half-transparent rows at the edges (they show up as dark lines in a JPEG).
let px = (side * scale).rounded(.down)
let out = scaled.composited(over: CIImage(color: .white)).cropped(to: CGRect(x: 0, y: 0, width: px, height: px))

let ctx = CIContext()
let cs = CGColorSpace(name: CGColorSpace.sRGB)!
try ctx.writeJPEGRepresentation(of: out, to: URL(fileURLWithPath: args[2]), colorSpace: cs, options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.88])
print("\(args[2]) \(Int(out.extent.width))x\(Int(out.extent.height)) instances=\(obs.allInstances.count)")
