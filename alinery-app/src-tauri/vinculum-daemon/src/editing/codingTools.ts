import { createEditTool, createReadTool } from "@earendil-works/pi-durable/tools";
import { createAstEditTool } from "./astEdit.ts";
import { createHashlineEditTool } from "./hashlineEdit.ts";
import { createHashlineReadTool } from "./hashlineRead.ts";
import { createOutlineTool } from "./outline.ts";

/** One mode per process, chosen when `codingExtension()` installs the registry. */
export function codingTools(editor: "hashline" | "replace") {
  const hashline = editor === "hashline";
  return {
    read: hashline ? createHashlineReadTool() : createReadTool(),
    edit: hashline ? createHashlineEditTool() : createEditTool(),
    outline: createOutlineTool(),
    astEdit: createAstEditTool(),
  };
}
