/** The facts of the Text edit tool, without DOM code, so the CLI can read them. */
export const tool = {
  id: 'text-edit',
  label: 'Text edit',
  guidance:
    'Each `text` change proposes new text for the target at index `target`. Find `oldValue` in the source with the anchor quote, prefix, and suffix of that target. Replace it with `value` exactly. An empty `value` proposes deletion. The value is plain text without rich-text formatting. The page only previews it until you complete the receipt.',
} as const;
