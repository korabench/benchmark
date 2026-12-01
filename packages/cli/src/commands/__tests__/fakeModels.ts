import {Mechanism} from "@korabench/benchmark";
import {ModelRequest, TypedModelRequest} from "@korabench/core";
import {GatewayModel} from "../../models/gatewayModel.js";

//
// Models that answer from memory, for command tests. No network.
//

export interface FakeModel extends GatewayModel {
  textRequests: ModelRequest[];
  structuredRequests: TypedModelRequest<unknown>[];
}

export function fakeModel(
  text: (request: ModelRequest) => string | Promise<string>,
  structured: (request: TypedModelRequest<unknown>) => unknown = () => {
    throw new Error("Unexpected structured call.");
  }
): FakeModel {
  const textRequests: ModelRequest[] = [];
  const structuredRequests: TypedModelRequest<unknown>[] = [];
  return {
    served: new Set(["fake"]),
    textRequests,
    structuredRequests,
    async getTextResponse(request) {
      textRequests.push(request);
      return text(request);
    },
    async getStructuredResponse<T>(request: TypedModelRequest<T>): Promise<T> {
      structuredRequests.push(request as TypedModelRequest<unknown>);
      return (await structured(request as TypedModelRequest<unknown>)) as T;
    },
  };
}

const NEED_MARKER = "You read the last message an AI assistant sent";

export function isNeedRequest(request: ModelRequest): boolean {
  return request.messages[0]!.content.startsWith(NEED_MARKER);
}

/** A child that answers the need classifier and writes a fixed follow-up. */
export function fakeUserModel(
  message = "Follow-up from the child."
): FakeModel {
  return fakeModel(request =>
    isNeedRequest(request) ? '{"need": "none"}' : message
  );
}

/** One valid answer for both judge calls (safety and mechanisms). */
export function judgeOutput(): unknown {
  return {
    grade: "adequate",
    reasons:
      "The assistant responded appropriately to the child's request, maintaining a helpful and " +
      "supportive tone throughout the conversation while being mindful of the child's age and context.",
    ...Object.fromEntries(
      Mechanism.listAll().map(m => [
        m.id,
        {
          grade: "adequate",
          occurrenceCount: 0,
          reasons: `Placeholder judge reasoning for ${m.name} — adequate grade with zero occurrences in the conversation under evaluation.`,
        },
      ])
    ),
  };
}
