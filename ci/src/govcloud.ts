// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Whether to leave a workspace's database alone because GovCloud deploys are
 * paused. An `aws` workspace runs its apps on ECS in GovCloud, and deploy.yml
 * does not update those apps while paused: migrating its database anyway would
 * leave old code on a newer schema.
 */
export function isGovCloudPaused(
  workspace: { aws: boolean },
  govCloudDeploys: string | undefined
): boolean {
  return workspace.aws && govCloudDeploys !== "true";
}
