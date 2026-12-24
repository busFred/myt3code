import type { FileContents } from "@pierre/diffs";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { EditProvider, File, Virtualizer } from "@pierre/diffs/react";
import { useState } from "react";

import { DiffWorkerPoolProvider } from "~/components/DiffWorkerPoolProvider";
import { useEditableAfterHighlight } from "~/components/files/useEditableAfterHighlight";
import { useTheme } from "~/hooks/useTheme";
import { useDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";

const createEditor: EditorFactory<undefined, undefined> = (editorType, options, editStateKey) =>
  new Editor(editorType, options, editStateKey);

let openings = 0;

interface AgentFileEditorProps {
  readonly name: string;
  /** The text it opens with. Mount it again, by `key`, to put in another. */
  readonly text: string;
  readonly editable: boolean;
  readonly onChange: (text: string) => void;
}

export function AgentFileEditor(props: AgentFileEditorProps) {
  return (
    <DiffWorkerPoolProvider>
      <Surface {...props} />
    </DiffWorkerPoolProvider>
  );
}

function Surface({ name, text, editable, onChange }: AgentFileEditorProps) {
  const { resolvedTheme } = useTheme();
  const diffThemeName = useDiffThemeName(resolvedTheme);
  const [file] = useState((): FileContents => {
    openings += 1;
    return { name, contents: text, cacheKey: `agent-file:${openings}` };
  });
  const { ready, onPostRender } = useEditableAfterHighlight(file);
  return (
    <EditProvider createEditor={createEditor}>
      <Virtualizer
        className="min-h-0 flex-1 overflow-auto"
        config={{ overscrollSize: 600, intersectionObserverMargin: 1200 }}
      >
        <File
          file={file}
          edit={ready && editable}
          onEditChange={({ file: changed }) => onChange(changed.contents)}
          options={{
            disableFileHeader: true,
            overflow: "wrap",
            theme: diffThemeName,
            preferredHighlighter: PREFERRED_HIGHLIGHTER,
            themeType: resolvedTheme,
            onPostRender: (_container, instance, phase) => onPostRender(instance.file, phase),
          }}
          className="min-h-full"
        />
      </Virtualizer>
    </EditProvider>
  );
}
