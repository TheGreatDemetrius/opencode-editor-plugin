import type { MountedSession, SessionScreen } from "@opencode/plugin/gui"
import type { FileTree } from "@opencode/plugin/gui/file"
import type { ChangeKind } from "@opencode/plugin/gui/review"
import { Dynamic } from "solid-js/web"

export interface LauncherTreeProps {
  tree: FileTree
  session: MountedSession
  screen: SessionScreen
  kinds?: ReadonlyMap<string, ChangeKind>
  active?: string
  onFileClick: (path: string) => void
}

// `FileTreeProps.allowed` is required, but the file plugin passes it through unchanged and its tree renders the live
// workspace when it is undefined. Keep the cast here, where live mode is the intent, until the public prop is optional.
const liveAllowed = undefined as unknown as readonly string[]

/** The launcher's live workspace tree, rendered through the file plugin's `FileTree` contract. */
export function LauncherTree(props: LauncherTreeProps) {
  return (
    <Dynamic
      component={props.tree.Tree}
      session={props.session}
      screen={props.screen}
      allowed={liveAllowed}
      kinds={props.kinds}
      active={props.active}
      onFileClick={props.onFileClick}
    />
  )
}
