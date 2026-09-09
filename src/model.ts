export interface PublishedManifest {
  schemaVersion: 1;
  game: string;
  version: string;
  android: {
    versionCode: number;
    packageName: string;
  };
  gitCommit: string;
  publishedAt: string;
  web: {
    archiveSha256: string;
    treeSha256: string;
    contentPath: string;
  };
  apk: {
    sha256: string;
    size: number;
    path: string;
    filename: string;
  };
}

export interface ChangeEntry {
  hash: string;
  subject: string;
  author: string;
  date: string;
}

export interface FilesystemWebArtifact {
  modifiedAt: number;
  repositoryRoot: string;
  archivePath: string;
  archiveSha256: string;
  contentPath: string;
  sourceSha256: string;
  origin: ArtifactOrigin;
}

export interface FilesystemApkArtifact {
  modifiedAt: number;
  repositoryRoot: string;
  path: string;
  sha256: string;
  size: number;
  filename: string;
  sourceSha256: string;
  packageName: string;
  origin: ArtifactOrigin;
}

export interface ArtifactOrigin {
  kind: "repository" | "worktree";
  label: string;
  branch?: string;
  registeredPath?: string;
  reachable: boolean;
}

export interface CatalogueAsset {
  root: "repository" | "runtime" | "catalogue";
  path: string;
  repositoryRoot?: string;
}

export interface CatalogueVersion {
  id: string;
  version: string;
  versionCode: number;
  lifecycle: string;
  gitCommit?: string;
  manifest?: PublishedManifest;
  filesystemWeb?: FilesystemWebArtifact;
  filesystemApk?: FilesystemApkArtifact;
  knownPlatforms?: Array<"web" | "apk">;
  builtAt?: string;
  source: ArtifactOrigin;
  availability: "available" | "unpublished" | "quarantined" | "unreachable";
  problem?: string;
}

export interface CatalogueGame {
  slug: string;
  name: string;
  status: string;
  icon?: CatalogueAsset;
  screenshot?: CatalogueAsset;
  versions: CatalogueVersion[];
}

export interface Catalogue {
  games: CatalogueGame[];
  issueUrl?: string;
}
