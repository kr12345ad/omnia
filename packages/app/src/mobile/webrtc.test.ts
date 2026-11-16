import { describe, expect, test } from "bun:test"
import { DEFAULT_PAIR_RELAY, connectRemote, pairingLink, parsePairingPayload } from "./webrtc"

const ID = "AbCdEfGhIjKlMnOpQrStUv"

describe("parsePairingPayload", () => {
  test("parses the public relay page link", () => {
    expect(parsePairingPayload(`https://omnia.openfoodpantry.org/pair/${ID}`)).toEqual({
      kind: "remote",
      relay: "https://omnia.openfoodpantry.org",
      id: ID,
      link: `https://omnia.openfoodpantry.org/pair/${ID}`,
    })
    expect(parsePairingPayload(`https://omnia.openfoodpantry.org/pair/${ID}/`)).toMatchObject({
      kind: "remote",
      id: ID,
    })
  })

  test("parses the omnia remote deep link", () => {
    expect(parsePairingPayload(`omnia://pair/remote?id=${ID}`)).toEqual({
      kind: "remote",
      relay: DEFAULT_PAIR_RELAY,
      id: ID,
      link: `${DEFAULT_PAIR_RELAY}/pair/${ID}`,
    })
    expect(parsePairingPayload(`omnia://pair/remote/${ID}`)).toMatchObject({ kind: "remote", id: ID })
    expect(parsePairingPayload(`omnia://pair/remote?id=${ID}&relay=https://staging.example.test`)).toMatchObject({
      kind: "remote",
      relay: "https://staging.example.test",
      link: `https://staging.example.test/pair/${ID}`,
    })
  })

  test("keeps the LAN payloads working", () => {
    expect(parsePairingPayload("omnia://pair?v=1&url=http%3A%2F%2F192.168.1.2%3A4000&token=abc")).toEqual({
      kind: "lan",
      url: "http://192.168.1.2:4000",
      token: "abc",
    })
    expect(parsePairingPayload("http://192.168.1.2:4000/#pair-code")).toEqual({
      kind: "lan",
      url: "http://192.168.1.2:4000",
      token: "pair-code",
    })
    expect(parsePairingPayload(JSON.stringify({ url: "http://192.168.1.2:4000", token: "abc" }))).toEqual({
      kind: "lan",
      url: "http://192.168.1.2:4000",
      token: "abc",
    })
  })

  test("rejects short ids, plaintext remote relays, and bad relay parameters", () => {
    expect(parsePairingPayload("https://omnia.openfoodpantry.org/pair/short")).toBeUndefined()
    expect(parsePairingPayload(`http://omnia.openfoodpantry.org/pair/${ID}`)).toBeUndefined()
    expect(parsePairingPayload(`omnia://pair/remote?id=short`)).toBeUndefined()
    expect(parsePairingPayload(`omnia://pair/remote?id=${ID}&relay=http://evil.example`)).toBeUndefined()
    expect(parsePairingPayload("https://omnia.openfoodpantry.org/other")).toBeUndefined()
  })

  test("round-trips the reconnect link", () => {
    const remote = parsePairingPayload(`https://omnia.openfoodpantry.org/pair/${ID}`)
    expect(remote).toBeDefined()
    if (remote === undefined) return
    expect(pairingLink(remote)).toBe(`https://omnia.openfoodpantry.org/pair/${ID}`)
    expect(parsePairingPayload(pairingLink(remote))).toEqual(remote)

    const lan = parsePairingPayload("omnia://pair?v=1&url=http%3A%2F%2F192.168.1.2%3A4000&token=abc")
    expect(lan).toBeDefined()
    if (lan === undefined) return
    expect(pairingLink(lan)).toBe("omnia://pair?v=1&url=http%3A%2F%2F192.168.1.2%3A4000&token=abc")
    expect(parsePairingPayload(pairingLink(lan))).toEqual(lan)
  })

  test("connectRemote refuses a link that is not a relay link", async () => {
    await expect(connectRemote("https://omnia.openfoodpantry.org/not-a-pairing-link")).rejects.toThrow(
      "not an Omnia remote pairing link",
    )
  })
})
