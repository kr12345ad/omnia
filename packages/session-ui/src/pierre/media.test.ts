import { describe, expect, test } from "bun:test"
import { dataUrlFromMediaValue, mediaKindFromPath } from "./media"

const pdf = (overrides: Record<string, unknown> = {}) => ({
  type: "binary",
  content: "JVBERi0xLjQK",
  encoding: "base64",
  mimeType: "application/pdf",
  ...overrides,
})

describe("media", () => {
  test("detects pdf paths", () => {
    expect(mediaKindFromPath("/tmp/report.pdf")).toBe("pdf")
    expect(mediaKindFromPath("/tmp/REPORT.PDF")).toBe("pdf")
    expect(mediaKindFromPath("/tmp/report.pdf.txt")).toBeUndefined()
  })

  test("builds base64 pdf data URLs", () => {
    expect(dataUrlFromMediaValue(pdf(), "pdf")).toBe("data:application/pdf;base64,JVBERi0xLjQK")
    expect(dataUrlFromMediaValue("data:application/pdf;base64,JVBERi0xLjQK", "pdf")).toBe(
      "data:application/pdf;base64,JVBERi0xLjQK",
    )
  })

  test("rejects non-base64 pdf values", () => {
    expect(dataUrlFromMediaValue(pdf({ content: "%PDF-1.4", encoding: "utf8" }), "pdf")).toBeUndefined()
    expect(dataUrlFromMediaValue(pdf({ encoding: undefined }), "pdf")).toBeUndefined()
    expect(dataUrlFromMediaValue("data:application/pdf;charset=utf-8,%PDF-1.4", "pdf")).toBeUndefined()
  })

  test("rejects non-pdf mime values", () => {
    expect(dataUrlFromMediaValue(pdf({ mimeType: "text/plain" }), "pdf")).toBeUndefined()
    expect(dataUrlFromMediaValue(pdf({ mimeType: "application/octet-stream" }), "pdf")).toBeUndefined()
    expect(dataUrlFromMediaValue(pdf({ mimeType: undefined }), "pdf")).toBeUndefined()
  })

  test("keeps image and audio behavior unchanged", () => {
    expect(mediaKindFromPath("/tmp/photo.png")).toBe("image")
    expect(mediaKindFromPath("/tmp/sound.mp3")).toBe("audio")
    expect(mediaKindFromPath("/tmp/icon.svg")).toBe("svg")

    expect(
      dataUrlFromMediaValue(
        { type: "binary", content: "iVBORw0KGgo=", encoding: "base64", mimeType: "image/png" },
        "image",
      ),
    ).toBe("data:image/png;base64,iVBORw0KGgo=")
    expect(
      dataUrlFromMediaValue(
        { type: "binary", content: "SUQz", encoding: "base64", mimeType: "audio/mpeg" },
        "audio",
      ),
    ).toBe("data:audio/mpeg;base64,SUQz")
    expect(
      dataUrlFromMediaValue(
        { type: "binary", content: "iVBORw0KGgo=", encoding: "base64", mimeType: "image/png" },
        "audio",
      ),
    ).toBeUndefined()
    expect(dataUrlFromMediaValue(pdf(), "image")).toBeUndefined()
    expect(dataUrlFromMediaValue(pdf(), "audio")).toBeUndefined()
  })
})
