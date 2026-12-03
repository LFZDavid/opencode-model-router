/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { activeProfile, readProfileNames } from "./sidebar-data.js"

function Sidebar() {
  const names = readProfileNames()
  const active = activeProfile()
  const label = active.source === "launch" ? `${active.name} (launch)` : active.source === "global" ? `${active.name} (global)` : "global"

  return (
    <box flexDirection="column">
      <text><b>Model Router</b></text>
      <text>active: {label}</text>
      {names.length === 0 ? (
        <text>no profiles</text>
      ) : (
        names.map((name) => (
          <text>{name === active.name ? "* " : "  "}{name}</text>
        ))
      )}
    </box>
  )
}

export default Plugin.define({
  id: "opencode-model-router.sidebar",
  setup(context) {
    return context.ui.slot({
      append: "sidebar.content",
      render: () => <Sidebar />,
    })
  },
})
