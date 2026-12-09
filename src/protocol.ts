// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

/** A HiFox task as the panel shows it (a trimmed copy of `hifox task list --output json`). */
export type HifoxTask = {
  id: string
  identifier: string
  title: string
  url: string
  statusName: string
  /** backlog | unstarted | started | completed | canceled */
  statusCategory: string
  priority: string
  updatedAt: string
  /** The parent's id (not identifier); null for a top-level task. */
  parentId: string | null
  /** False for a parent fetched only to group the person's tasks: someone else owns it. */
  mine: boolean
  /** Assignee names from the organization directory; empty when unassigned. */
  assignees: string[]
}

export type HifoxTaskDetail = HifoxTask & { description: string }

/** `environment` names a paired remote Orca server; absent for this machine's projects. */
export type GitProject = { id: string; name: string; hostId: string | null; environment?: string }

/** Where a task already has a workspace, found by its branch (`rt-1202`). */
export type StartedAt = {
  workspaceId: string
  label: string
  environment?: string
  /** Whether an agent runs there; false means someone made the workspace but nobody works in it. */
  hasAgent: boolean
}

/** A workspace this plugin started from a task. */
export type TaskLink = { workspaceId: string; identifier: string; title: string; url: string; environment?: string }

declare module 'orca' {
  interface PluginRequests {
    /** Who the CLI is signed in as; `error` when the CLI is missing or signed out. */
    'hifox.whoami': { output: { ok: boolean; name?: string; email?: string; error?: string } }
    /** Every task assigned to the signed-in person, plus parents they don't own; the panel filters. */
    'hifox.tasks': { output: { tasks: HifoxTask[]; error?: string } }
    /** Workspaces whose branch is a task identifier, keyed by identifier. */
    'hifox.startedMap': { output: { started: Record<string, StartedAt[]> } }
    /** Starts an agent in a workspace that already exists, with the task's description as its prompt. */
    'hifox.startAgent': {
      input: { identifier: string; workspaceId: string; environment?: string; agent: string }
      output: { agent?: string; statusChanged?: string; warning?: string; error?: string }
    }
    /** Bots the person can hand a task to. */
    'orca.bots': { output: { bots: { name: string; agent: string; specialty: string; server?: string }[]; error?: string } }
    /** Hands a task to a bot as a new chat; the bot plans and starts it. */
    'hifox.handToBot': {
      input: {
        identifier: string
        bot: string
        server?: string
        /** Where the person wants the work done; the bot treats it as the preferred place. */
        project?: { id: string; name: string; environment?: string }
        /** An existing workspace of the task to continue in. */
        workspace?: { workspaceId: string; label: string; environment?: string }
      }
      output: { statusChanged?: string; warning?: string; error?: string; viaHome?: boolean }
    }
    /** Shows a workspace, local or on a paired server. */
    'orca.openWorkspace': { input: { workspaceId: string; environment?: string }; output: { error?: string } }
    'hifox.task': { input: { identifier: string }; output: { task?: HifoxTaskDetail; error?: string } }
    /** Git projects in Orca a task can start in. */
    'orca.projects': { output: { projects: GitProject[]; errors?: string[] } }
    /** Creates a worktree for the task, starts the agent, and optionally moves the task status. */
    'hifox.start': {
      /** `agent` overrides the setting for this start: `claude`, `codex` or `none`. */
      input: { identifier: string; projectId: string; hostId: string | null; environment?: string; agent?: string }
      output: {
        workspaceId?: string
        /** Where it was created, as the panel shows it: `本机 / pipeline`. */
        where?: string
        branch?: string
        /** The agent started there, or null when none was. */
        agent?: string | null
        statusChanged?: string
        warning?: string
        error?: string
      }
    }
    /** The task linked to the focused workspace, if this plugin started it. */
    'hifox.currentLink': { output: { link: TaskLink | null } }
  }
  interface PluginPanelEvents {
    /** Posted after a task starts in a new workspace. */
    'hifox.started': { link: TaskLink }
  }
}
