import { Effect, Schema } from "effect"
import * as path from "path"
import * as Tool from "./tool"
import DESCRIPTION from "./pdf.txt"
import { InstanceState } from "@/effect/instance-state"
import { assertExternalDirectoryEffect } from "./external-directory"
import { FSUtil } from "@opencode-ai/core/fs-util"
import type { PDFDocument, PDFField } from "pdf-lib"

type PdfLib = typeof import("pdf-lib")
type FieldValue = string | boolean | readonly string[]
type FieldType = "text" | "checkbox" | "radio" | "dropdown" | "optionlist" | "button" | "signature" | "unknown"
type Change = { name: string; before: FieldValue | null; after: FieldValue }
type Skipped = { field: string; reason: string }
type Metadata = {
  filepath: string
  inputPath?: string
  pages?: number
  fieldCount?: number
  xfa?: boolean
  filled?: number
  skipped?: Skipped[]
  flattened?: boolean
}

const FieldValueSchema = Schema.Union([Schema.String, Schema.Boolean, Schema.Array(Schema.String)])

export const Parameters = Schema.Struct({
  action: Schema.Literals(["inspect", "fill"]).annotate({
    description: "Inspect the form fields or fill them.",
  }),
  filePath: Schema.String.annotate({
    description: "Path to the PDF. Relative paths resolve against the instance directory.",
  }),
  outputPath: Schema.optional(Schema.String).annotate({
    description: "Output path for fill (defaults to <input>-filled.pdf next to the input).",
  }),
  fields: Schema.optional(Schema.Record(Schema.String, FieldValueSchema)).annotate({
    description:
      "Field name to value. Text fields take a string, checkboxes a boolean, and radio/dropdown/option-list fields an option string or array of option strings.",
  }),
  flatten: Schema.optional(Schema.Boolean).annotate({
    description: "Flatten the form after filling (default false).",
  }),
})

export const PdfFormTool = Tool.define<typeof Parameters, Metadata, FSUtil.Service>(
  "pdf_form",
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params, ctx) =>
        Effect.gen(function* () {
          const instance = yield* InstanceState.context
          const pdf = yield* Effect.promise(() => import("pdf-lib"))
          const filepath = resolvePath(instance.directory, params.filePath)
          yield* assertExternalDirectoryEffect(ctx, filepath)

          const info = yield* fs.stat(filepath).pipe(
            Effect.catchIf(
              (error) => "reason" in error && error.reason._tag === "NotFound",
              () => Effect.void,
            ),
          )
          if (!info) throw new Error(`PDF file not found: ${filepath}`)
          if (info.type === "Directory") throw new Error(`Path is a directory, not a PDF file: ${filepath}`)

          const bytes = yield* fs.readFile(filepath)
          const doc = yield* loadPdf(pdf, bytes, filepath)
          const acroForm = acroFormDict(pdf, doc)
          const xfa = Boolean(acroForm?.has(pdf.PDFName.of("XFA")))

          if (params.action === "inspect") {
            const summary = inspect(pdf, doc, acroForm !== undefined, xfa)
            return {
              title: path.relative(instance.worktree, filepath),
              metadata: {
                filepath,
                pages: summary.pages,
                fieldCount: summary.fieldCount,
                xfa,
              },
              output: JSON.stringify(summary),
            }
          }

          if (xfa) {
            throw new Error(
              `PDF uses XFA forms, which pdf-lib cannot read or modify: ${filepath}. Convert it to a standard AcroForm PDF or flatten it in a PDF viewer first.`,
            )
          }

          const form = acroForm ? doc.getForm() : undefined
          const fields = form?.getFields() ?? []
          const applied = applyFields(pdf, fields, params.fields ?? {})
          const outputPath = resolveOutputPath(instance.directory, filepath, params.outputPath)
          if (outputPath !== filepath) yield* assertExternalDirectoryEffect(ctx, outputPath)

          const flatten = params.flatten === true
          const diff = renderDiff(filepath, outputPath, applied.changes, applied.skipped, flatten)
          yield* ctx.ask({
            permission: "edit",
            patterns: [path.relative(instance.worktree, outputPath)],
            always: ["*"],
            metadata: {
              filepath: outputPath,
              diff,
            },
          })

          if (form) {
            yield* Effect.try({
              try: () => {
                if (flatten) form.flatten()
                else form.updateFieldAppearances()
              },
              catch: (error) =>
                new Error(
                  `Failed to ${flatten ? "flatten" : "update appearances for"} the PDF form: ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                ),
            }).pipe(Effect.orDie)
          }
          const output = yield* Effect.promise(() => doc.save())
          yield* fs.writeWithDirs(outputPath, output)

          return {
            title: path.relative(instance.worktree, outputPath),
            metadata: {
              filepath: outputPath,
              inputPath: filepath,
              filled: applied.changes.length,
              skipped: applied.skipped,
              flattened: flatten,
            },
            output: JSON.stringify({
              outputPath,
              filled: applied.changes.length,
              skipped: applied.skipped,
              flattened: flatten,
            }),
          }
        }).pipe(Effect.orDie),
    }
  }),
)

function inspect(pdf: PdfLib, doc: PDFDocument, hasForm: boolean, xfa: boolean) {
  const fields = hasForm ? doc.getForm().getFields() : []
  return {
    pages: doc.getPageCount(),
    fieldCount: fields.length,
    xfa,
    fields: fields.map((field) => {
      const options = fieldOptions(pdf, field)
      return {
        name: field.getName(),
        type: fieldType(pdf, field),
        value: readField(pdf, field),
        ...(options ? { options } : {}),
        required: field.isRequired(),
        readOnly: field.isReadOnly(),
      }
    }),
  }
}

function fieldType(pdf: PdfLib, field: PDFField): FieldType {
  if (field instanceof pdf.PDFTextField) return "text"
  if (field instanceof pdf.PDFCheckBox) return "checkbox"
  if (field instanceof pdf.PDFRadioGroup) return "radio"
  if (field instanceof pdf.PDFDropdown) return "dropdown"
  if (field instanceof pdf.PDFOptionList) return "optionlist"
  if (field instanceof pdf.PDFButton) return "button"
  if (field instanceof pdf.PDFSignature) return "signature"
  return "unknown"
}

function fieldOptions(pdf: PdfLib, field: PDFField) {
  if (field instanceof pdf.PDFRadioGroup || field instanceof pdf.PDFDropdown || field instanceof pdf.PDFOptionList) {
    return field.getOptions()
  }
  return undefined
}

function readField(pdf: PdfLib, field: PDFField): FieldValue | null {
  if (field instanceof pdf.PDFTextField) {
    // Rich text fields throw from getText(); they can still be written by setText().
    try {
      return field.getText() ?? ""
    } catch {
      return null
    }
  }
  if (field instanceof pdf.PDFCheckBox) return field.isChecked()
  if (field instanceof pdf.PDFRadioGroup) return field.getSelected() ?? null
  if (field instanceof pdf.PDFDropdown || field instanceof pdf.PDFOptionList) return field.getSelected()
  return null
}

function applyFields(pdf: PdfLib, fields: PDFField[], values: Record<string, FieldValue>) {
  const byName = new Map(fields.map((field) => [field.getName(), field]))
  const valid = validFields(pdf, fields)
  const unknown = Object.keys(values).filter((name) => !byName.has(name))
  if (unknown.length > 0) {
    throw new Error(
      `Unknown PDF form field${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}.\n\n${valid}`,
    )
  }

  const changes: Change[] = []
  const skipped: Skipped[] = []
  for (const [name, value] of Object.entries(values)) {
    const field = byName.get(name)
    if (!field) throw new Error(`Unknown PDF form field: ${name}.\n\n${valid}`)
    validateField(pdf, field, value, valid)
    if (field.isReadOnly()) {
      skipped.push({ field: name, reason: "field is read-only" })
      continue
    }
    const before = readField(pdf, field)
    changes.push({ name, before, after: applyField(pdf, field, value, valid) })
  }
  return { changes, skipped }
}

function validateField(pdf: PdfLib, field: PDFField, value: FieldValue, valid: string) {
  const name = field.getName()

  if (field instanceof pdf.PDFTextField) {
    if (typeof value !== "string") throw mismatch(name, "text", "a string", value, valid)
    const maxLength = field.getMaxLength()
    if (maxLength !== undefined && value.length > maxLength) {
      throw new Error(`Field "${name}" accepts at most ${maxLength} characters (received ${value.length}).`)
    }
    return
  }

  if (field instanceof pdf.PDFCheckBox) {
    if (typeof value !== "boolean") throw mismatch(name, "checkbox", "a boolean", value, valid)
    return
  }

  if (field instanceof pdf.PDFRadioGroup) {
    const selected = radioValue(value)
    if (selected === undefined) throw mismatch(name, "radio", "a single option string", value, valid)
    requireOption(name, "radio", field.getOptions(), selected)
    return
  }

  if (field instanceof pdf.PDFDropdown) {
    const selected = choiceValues(value)
    if (!selected) throw mismatch(name, "dropdown", "a string or string[]", value, valid)
    if (!field.isMultiselect() && selected.length > 1) {
      throw new Error(`Field "${name}" is a single-select dropdown; provide one option or a one-element array.`)
    }
    if (!field.isEditable()) selected.forEach((option) => requireOption(name, "dropdown", field.getOptions(), option))
    return
  }

  if (field instanceof pdf.PDFOptionList) {
    const selected = choiceValues(value)
    if (!selected) throw mismatch(name, "optionlist", "a string or string[]", value, valid)
    if (!field.isMultiselect() && selected.length > 1) {
      throw new Error(`Field "${name}" is a single-select option list; provide one option or a one-element array.`)
    }
    selected.forEach((option) => requireOption(name, "optionlist", field.getOptions(), option))
    return
  }

  throw new Error(`Field "${name}" is a ${fieldType(pdf, field)} field and cannot be filled.\n\n${valid}`)
}

function applyField(pdf: PdfLib, field: PDFField, value: FieldValue, valid: string): FieldValue {
  const name = field.getName()

  if (field instanceof pdf.PDFTextField) {
    if (typeof value !== "string") throw mismatch(name, "text", "a string", value, valid)
    field.setText(value)
    return value
  }

  if (field instanceof pdf.PDFCheckBox) {
    if (typeof value !== "boolean") throw mismatch(name, "checkbox", "a boolean", value, valid)
    if (value) field.check()
    else field.uncheck()
    return value
  }

  if (field instanceof pdf.PDFRadioGroup) {
    const selected = radioValue(value)
    if (selected === undefined) throw mismatch(name, "radio", "a single option string", value, valid)
    field.select(selected)
    return selected
  }

  if (field instanceof pdf.PDFDropdown) {
    const selected = choiceValues(value)
    if (!selected) throw mismatch(name, "dropdown", "a string or string[]", value, valid)
    field.select([...selected])
    return selected
  }

  if (field instanceof pdf.PDFOptionList) {
    const selected = choiceValues(value)
    if (!selected) throw mismatch(name, "optionlist", "a string or string[]", value, valid)
    field.select([...selected])
    return selected
  }

  throw new Error(`Field "${name}" is a ${fieldType(pdf, field)} field and cannot be filled.\n\n${valid}`)
}

function radioValue(value: FieldValue) {
  if (typeof value === "string") return value
  if (Array.isArray(value) && value.length === 1) return value[0]
  return undefined
}

function choiceValues(value: FieldValue) {
  if (typeof value === "string") return [value]
  if (Array.isArray(value)) return value
  return undefined
}

function requireOption(name: string, type: FieldType, options: string[], value: string) {
  if (options.includes(value)) return
  throw new Error(
    `Field "${name}" (${type}) does not have option ${JSON.stringify(value)}. Available options: ${
      options.length > 0 ? options.map((option) => JSON.stringify(option)).join(", ") : "(none)"
    }.`,
  )
}

function mismatch(name: string, type: FieldType, expected: string, value: FieldValue, valid: string) {
  return new Error(
    `Field "${name}" is a ${type} field and requires ${expected} (received ${JSON.stringify(value)}).\n\n${valid}`,
  )
}

function describeField(pdf: PdfLib, field: PDFField) {
  const options = fieldOptions(pdf, field)
  return options
    ? `${field.getName()} (${fieldType(pdf, field)}: ${options.join(", ")})`
    : `${field.getName()} (${fieldType(pdf, field)})`
}

function validFields(pdf: PdfLib, fields: PDFField[]) {
  if (fields.length === 0) return "This PDF has no fillable AcroForm fields."
  return `Valid fields:\n${fields.map((field) => `- ${describeField(pdf, field)}`).join("\n")}`
}

function renderDiff(input: string, output: string, changes: Change[], skipped: Skipped[], flatten: boolean) {
  return [
    `--- ${path.basename(input)}`,
    `+++ ${path.basename(output)}`,
    `@@ ${changes.length} field${changes.length === 1 ? "" : "s"} @@`,
    ...changes.flatMap((change) => [
      `- ${change.name}: ${formatValue(change.before)}`,
      `+ ${change.name}: ${formatValue(change.after)}`,
    ]),
    ...skipped.map((item) => `+ skip ${item.field} (${item.reason})`),
    ...(flatten ? ["+ flatten form"] : []),
  ].join("\n")
}

function formatValue(value: FieldValue | null) {
  const text = value === null ? "null" : JSON.stringify(value)
  return text.length > 200 ? `${text.slice(0, 197)}...` : text
}

function resolvePath(directory: string, filepath: string) {
  const resolved = path.isAbsolute(filepath) ? filepath : path.join(directory, filepath)
  return process.platform === "win32" ? FSUtil.normalizePath(resolved) : resolved
}

function resolveOutputPath(directory: string, input: string, output?: string) {
  if (output) return resolvePath(directory, output)
  return path.join(path.dirname(input), `${path.basename(input, path.extname(input))}-filled.pdf`)
}

function acroFormDict(pdf: PdfLib, doc: PDFDocument) {
  return doc.catalog.lookup(pdf.PDFName.of("AcroForm"), pdf.PDFDict)
}

function loadPdf(pdf: PdfLib, bytes: Uint8Array, filepath: string) {
  return Effect.tryPromise({
    try: () => pdf.PDFDocument.load(bytes, { updateMetadata: false }),
    catch: (error) =>
      new Error(
        error instanceof pdf.EncryptedPDFError
          ? `PDF is encrypted and cannot be modified: ${filepath}. Decrypt it first.`
          : `Failed to parse PDF ${filepath}: ${error instanceof Error ? error.message : String(error)}`,
      ),
  }).pipe(Effect.orDie)
}
