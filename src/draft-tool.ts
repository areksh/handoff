// Imported by the Claude Code mod, which cannot load Node modules.
export const DRAFT_TOOL = {
  name: "handoff_draft",
  description:
    "Save a draft handoff prompt for continuing this work in a new session. The user reviews it and decides what to do with it; nothing starts on its own. Use it only when the user asks for a handoff.",
  input: {
    type: "object",
    properties: {
      summary: {
        type: "string",
        description: "The handoff text: context, decisions and what to do next. Do not list the files here.",
      },
      files: {
        type: "array",
        description: "Files for the next session, most important first",
        items: {
          type: "object",
          properties: {
            path: { type: "string", description: "Path relative to the project, or absolute" },
            description: { type: "string", description: "What the file holds and why it matters" },
            read: {
              type: "boolean",
              description: "true to load the file's contents at the start, false to only mention it",
            },
          },
          required: ["path", "description", "read"],
          additionalProperties: false,
        },
      },
    },
    required: ["summary"],
    additionalProperties: false,
  },
}
