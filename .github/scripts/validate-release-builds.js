const required = {
  core: ['easytier-linux-x86_64', 'easytier-windows-x86_64'],
  gui: ['easytier-gui-windows-x86_64'],
  mobile: ['easytier-mobile-android-aarch64'],
};

async function selectArtifacts(github, repo, workflow, runId) {
  const uploaded = await github.paginate(github.rest.actions.listWorkflowRunArtifacts, {
    ...repo, run_id: runId, per_page: 100,
  });
  // A failed-job rerun can leave older artifacts with the same name.
  return required[workflow].map(name => {
    const latest = uploaded.filter(item => item.name === name).sort((a, b) => b.id - a.id)[0];
    if (!latest || latest.expired) throw new Error(`${workflow}: ${name} missing or expired.`);
    return { id: latest.id, name };
  });
}

module.exports = async ({ github, context, core }) => {
  const artifacts = {};
  let commit;
  let builtAt;
  for (const workflow of Object.keys(required)) {
    const runId = Number(process.env[`${workflow.toUpperCase()}_RUN_ID`]);
    const { data: run } = await github.rest.actions.getWorkflowRun({
      ...context.repo, run_id: runId,
    });
    const fullBuild = run.event === 'workflow_dispatch' ||
      (run.event === 'push' && run.head_branch?.startsWith('releases/'));
    if (run.path !== `.github/workflows/${workflow}.yml` || run.conclusion !== 'success' || !fullBuild) {
      throw new Error(`${workflow}: run ${runId} must be a successful full build.`);
    }
    if (commit && run.head_sha !== commit) {
      throw new Error('Core, GUI and Mobile must be built from the same commit.');
    }
    commit = run.head_sha;
    const completed = new Date(run.updated_at).toISOString();
    if (!builtAt || completed > builtAt) builtAt = completed;
    artifacts[workflow] = await selectArtifacts(github, context.repo, workflow, runId);
    core.info(`${workflow}: validated full build ${runId} at ${commit}.`);
  }
  return { commit, builtAt, artifacts };
};

module.exports.selectArtifacts = selectArtifacts;
