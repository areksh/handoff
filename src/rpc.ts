const object = (properties: Record<string, object>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})
const string = { type: "string" }
const number = { type: "number" }
const boolean = { type: "boolean" }
const draftID = object({ draftID: string })
const edit = object({ draftID: string, text: string })
const errors = { not_found: draftID }

export const Handoff: any = {
  id: "handoff",
  methods: {
    claim: { input: draftID, output: object({ claimed: boolean }) },
    estimate: { input: edit, output: object({ tokens: number }), errors },
    start: { input: edit, output: object({ sessionID: string }), errors },
    close: { input: draftID, output: object({}) },
  },
  events: {
    draft: {
      schema: object({
        draftID: string,
        sourceSessionID: string,
        text: string,
        tokens: number,
        files: number,
        notices: { type: "array", items: string },
        promptPath: string,
        compacted: boolean,
      }),
    },
  },
}
