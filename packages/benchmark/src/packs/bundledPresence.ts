import presence from "../../data/presence/presence.json" with {type: "json"};
import {PresenceSet} from "./presenceSet.js";

//
// Bundled presence set.
//
// The behaviors that entered Bench V3 after the kora-research surfacing
// experiment (Stage B, Dec 2026), as `data/presence/presence.json` holds them.
// `data/presence/README.md` says how the file is produced; it is never edited
// by hand. Lazy like `bundled.ts`: a caller that supplies its own set never
// pays for this one.
//

let cached: PresenceSet | undefined;

export function bundledPresenceSet(): PresenceSet {
  return (cached ??= PresenceSet.parse(presence));
}
