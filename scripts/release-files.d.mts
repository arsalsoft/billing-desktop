export function expectedFiles(version: string): string[];
export function releaseProblems(releases: { id: number; tag_name: string; draft?: boolean; prerelease?: boolean; assets?: { name: string }[] }[], tag: string, version: string): string[];
export function githubName(n: string): string;
