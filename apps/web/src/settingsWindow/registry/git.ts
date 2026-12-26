import { msg } from "gt-react";

import type { SettingsGroupDefinition } from "./types";

export const GIT_GROUP = {
  id: "git",
  name: msg("Projects and Git"),
  pages: [
    {
      id: "git-projects",
      name: msg("Projects"),
      sections: [
        {
          id: "projects-list",
          name: msg("Your projects"),
          settings: [
            {
              id: "project-repositories",
              name: msg("Repositories"),
              help: msg("The repositories a project is made of."),
            },
          ],
        },
        {
          id: "projects-actions",
          name: msg("Actions"),
          settings: [
            {
              id: "project-actions",
              name: msg("Project actions"),
              help: msg("Commands such as test or build, one click away."),
              differs: "project",
            },
          ],
        },
        {
          id: "projects-adding",
          name: msg("Adding projects"),
          settings: [
            {
              id: "add-project-starts-in",
              name: msg("Start looking in"),
              help: msg("Where the folder browser opens."),
              differs: "never",
            },
            {
              id: "import-projects",
              name: msg("Import projects"),
              help: msg("Those your agents worked on before, with their sessions."),
            },
            {
              id: "ghq-clone-layout",
              name: msg("Sort clones into folders"),
              help: msg("Uses github.com/owner/repo below that folder."),
              differs: "machine",
            },
          ],
        },
        {
          id: "project-overview-section",
          name: "",
          onScreen: msg("A project"),
          settings: [
            {
              id: "project-overview",
              name: msg("Project"),
              help: msg("Its folders, icon, color and own settings."),
              replaces: ["project-defaults"],
            },
          ],
        },
      ],
    },
    {
      id: "git-pull-requests",
      name: msg("Git and pull requests"),
      sections: [
        {
          id: "git-accounts",
          name: msg("Accounts"),
          settings: [
            {
              id: "source-control",
              name: msg("Git accounts"),
              help: msg("GitHub, GitLab and others."),
            },
          ],
        },
        {
          id: "git-up-to-date",
          name: msg("Keeping up to date"),
          settings: [
            {
              id: "automatic-pull",
              name: msg("Pull automatically"),
              help: msg("Only when you have no changes of your own."),
              differs: "project",
            },
            {
              id: "git-fetch-interval",
              name: msg("Look for new commits every"),
              differs: "machine",
            },
          ],
        },
        {
          id: "git-writing",
          name: msg("Writing"),
          settings: [
            {
              id: "source-control-writer-model",
              name: msg("Model"),
              help: msg("Writes commits, pull requests and branch names."),
              differs: "project",
            },
            { id: "source-control-writing-style", name: msg("Style"), differs: "project" },
            {
              id: "follow-change-request-templates",
              name: msg("Use the repository's template"),
              help: msg("When it has one for pull requests."),
              differs: "project",
            },
          ],
        },
        {
          id: "git-merging",
          name: msg("Merging"),
          settings: [
            { id: "pull-request-merge-method", name: msg("How to merge"), differs: "project" },
            {
              id: "remove-agent-credits-on-merge",
              name: msg("Remove agent credits"),
              help: msg("Keeps the names of people."),
              differs: "project",
            },
          ],
        },
        {
          id: "git-review-guides",
          name: msg("Review guides"),
          settings: [
            {
              id: "review-guides",
              name: msg("Add a guide to pull requests"),
              help: msg("An agent explains the changes. Beta."),
              differs: "computer",
            },
            { id: "review-guide-model", name: msg("Model"), differs: "project", indent: true },
            {
              id: "review-guide-instructions",
              name: msg("Instructions"),
              help: msg("What to show first or skip."),
              differs: "project",
              indent: true,
            },
          ],
        },
        {
          id: "git-sharing",
          name: msg("Sharing"),
          settings: [
            {
              id: "pull-request-routing",
              name: msg("Share pull request work"),
              help: msg("Which machine looks after which pull requests."),
            },
          ],
        },
      ],
    },
    {
      id: "git-issues",
      name: msg("Issues"),
      sections: [
        {
          id: "issues-trackers",
          name: msg("Trackers"),
          list: true,
          settings: [
            {
              id: "issue-trackers",
              name: msg("Trackers"),
              help: msg("GitHub issues, Linear and Jira."),
            },
          ],
        },
      ],
    },
    {
      id: "git-worktrees",
      name: msg("Worktrees"),
      sections: [
        {
          id: "worktrees-new",
          name: msg("New worktrees"),
          settings: [
            {
              id: "storage-worktrees-location",
              name: msg("Folder"),
              help: msg("Empty uses the T3 Code folder."),
              differs: "never",
            },
            { id: "worktree-branch-naming", name: msg("Branch names"), differs: "project" },
            {
              id: "worktree-submodules",
              name: msg("Submodules"),
              help: msg("How they are filled in."),
              differs: "project",
            },
            {
              id: "worktree-fast-checkout",
              name: msg("Fast checkout"),
              help: msg(
                "Prepares the worktree while you type. On a Mac, copies the files instantly.",
              ),
              differs: "machine",
            },
          ],
        },
        {
          id: "worktrees-cleanup",
          name: msg("Cleanup"),
          settings: [
            { id: "storage-worktrees", name: msg("Delete old worktrees"), differs: "project" },
            {
              id: "storage-worktree-keep-when",
              name: msg("Keep them if they have"),
              help: msg("So you don't lose work."),
              differs: "project",
              indent: true,
            },
          ],
        },
      ],
    },
  ],
} as const satisfies SettingsGroupDefinition;
