// Renders terminal frames to PNG with macOS's own text drawing (CoreText).
// Input: a JSON file of frames, each a list of [kind, text] lines plus a cursor flag (written by make_gif.py).
// Usage: swift scripts/demo/render.swift frames.json out-dir [title]
import AppKit
import Foundation

struct Frame: Decodable { let lines: [[String]]; let cursor: Bool }

let args = CommandLine.arguments
let frames = try JSONDecoder().decode([Frame].self, from: Data(contentsOf: URL(fileURLWithPath: args[1])))
let outDir = URL(fileURLWithPath: args[2])

let W = 960, H = 600, pad: CGFloat = 24, lineH: CGFloat = 22, top: CGFloat = 50
let font = NSFont(name: "Menlo", size: 15) ?? NSFont.monospacedSystemFont(ofSize: 15, weight: .regular)
func color(_ hex: Int) -> NSColor {
  NSColor(srgbRed: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
}
let bg = color(0x1d2026), fg = color(0xd7dae0), dim = color(0x7f8792), green = color(0x98c379), yellow = color(0xe5c07b), bar = color(0x2b2f37)
let maxLines = Int((CGFloat(H) - top - pad) / lineH)

func draw(_ s: String, _ x: CGFloat, _ yTop: CGFloat, _ c: NSColor) -> CGFloat {
  let a = NSAttributedString(string: s, attributes: [.font: font, .foregroundColor: c])
  a.draw(at: NSPoint(x: x, y: CGFloat(H) - yTop - lineH + 4))
  return a.size().width
}

for (n, f) in frames.enumerated() {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: W, pixelsHigh: H, bitsPerSample: 8, samplesPerPixel: 4,
                             hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  bg.setFill(); NSRect(x: 0, y: 0, width: W, height: H).fill()
  bar.setFill(); NSRect(x: 0, y: H - 30, width: W, height: 30).fill()
  for (i, c) in [0xe06c75, 0xe5c07b, 0x98c379].enumerated() {
    color(c).setFill(); NSBezierPath(ovalIn: NSRect(x: 14 + i * 22, y: H - 21, width: 12, height: 12)).fill()
  }
  let title = NSAttributedString(string: args.count > 3 ? args[3] : "demo", attributes: [.font: font, .foregroundColor: dim])
  title.draw(at: NSPoint(x: (CGFloat(W) - title.size().width) / 2, y: CGFloat(H) - 23))

  let visible = Array(f.lines.suffix(maxLines))
  var y = top, endX = pad
  for l in visible {
    let kind = l[0], text = l[1]
    var x = pad
    if kind == "cmd" { _ = draw("$", x, y, green); x += 18 } else if kind == "cont" { x += 18 }
    endX = x + draw(text, x, y, kind == "hi" ? yellow : fg)
    y += lineH
  }
  if f.cursor {
    fg.setFill(); NSRect(x: endX + 2, y: CGFloat(H) - y + 3, width: 8, height: lineH - 6).fill()
  }
  NSGraphicsContext.restoreGraphicsState()
  let png = rep.representation(using: .png, properties: [:])!
  try png.write(to: outDir.appendingPathComponent(String(format: "%04d.png", n)))
}
