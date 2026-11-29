// Reads the words on a screenshot (Apple's own text recognition), for the
// Apple Watch check in the phone tests. usage: swift ocr.swift IMAGE
import Foundation
import Vision
import AppKit
let url = URL(fileURLWithPath: CommandLine.arguments[1])
guard let img = NSImage(contentsOf: url), let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { print(""); exit(0) }
let req = VNRecognizeTextRequest()
req.recognitionLevel = .accurate
try? VNImageRequestHandler(cgImage: cg).perform([req])
if CommandLine.arguments.contains("--rows") {
  var rows: [(y: CGFloat, words: [(x: CGFloat, text: String)])] = []
  let results = (req.results ?? []).sorted { $0.boundingBox.midY > $1.boundingBox.midY }
  for result in results {
    guard let text = result.topCandidates(1).first?.string else { continue }
    let box = result.boundingBox
    if let index = rows.firstIndex(where: { abs($0.y - box.midY) < 0.025 }) {
      rows[index].words.append((box.minX, text))
    } else {
      rows.append((box.midY, [(box.minX, text)]))
    }
  }
  for row in rows {
    print(row.words.sorted { $0.x < $1.x }.map { $0.text }.joined(separator: " "))
  }
} else {
  print((req.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " "))
}
