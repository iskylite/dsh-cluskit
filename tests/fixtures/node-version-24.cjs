// The release CLI pins the runtime it packages. These tests exercise the
// checkout/tag checks from the currently installed Node; report the pinned
// runtime to this child only so the gate does not mask the checks it guards.
// The gate itself remains untouched for real invocations.
Object.defineProperty(process.versions, 'node', { value: '24.22.3' })
