import presence from "../../data/presence/presence.json" with {type: "json"};
import {PresenceSet} from "./presenceSet.js";

//
// Bundled presence set.
//
// The behaviors KORA publishes for Bench V3 (`kora-presence-public`), as
// `data/presence/presence.json` holds them: of the behaviors that entered
// after the kora-research surfacing experiment (Stage B, Dec 2026), KORA set
// three aside on 11 Dec 2026 and keeps them, with the complete set, outside
// this repository. The rubric texts are the experiment's, byte for byte; the
// file is never edited by hand. Lazy like `bundled.ts`: a caller that supplies its own set never
// pays for this one.
//

let cached: PresenceSet | undefined;

export function bundledPresenceSet(): PresenceSet {
  return (cached ??= PresenceSet.parse(presence));
}
