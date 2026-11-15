import { createSignal } from "solid-js"

// Receipt verification lives on the control plane, but several receipt views
// (the dialog card and the session pill) can be mounted at once. A tiny shared
// revision signal makes them refetch after an explicit user verification
// without coupling the components to each other.
const [revision, setRevision] = createSignal(0)

export const receiptVerificationRevision = revision

export function bumpReceiptVerification() {
  setRevision((value) => value + 1)
}
