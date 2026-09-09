export interface ChangeEntry {
  hash: string;
  subject: string;
  author: string;
  date: string;
}

export interface GameDescriptor {
  name: string;
  status: string;
  packageName?: string;
  issueUrl?: string;
}

export interface BuildDeclaration {
  schemaVersion: 1;
  version: string;
  versionCode: number;
  builtAt: string;
  gitCommit?: string;
  sourceLabel?: string;
  game: GameDescriptor;
  changes?: ChangeEntry[];
}

export interface GamesFactoryApkReceipt {
  schemaVersion: 1;
  kind: "games-factory-debug-apk-host-qualification";
  game: string;
  sourceSha256: string;
  artifactPath: string;
  artifactSha256: string;
  package: string;
  versionName: string;
  versionCode: number;
  qualifiedAt: string;
  [key: string]: unknown;
}

export interface StoredWebArtifact {
  sha256: string;
  size: number;
  archivePath: string;
  contentPath: string;
  uploadedAt: string;
}

export interface StoredApkArtifact {
  sha256: string;
  size: number;
  path: string;
  filename: string;
  packageName: string;
  uploadedAt: string;
}

export interface CatalogueVersion {
  id: string;
  sourceSha256: string;
  version: string;
  versionCode: number;
  builtAt: string;
  gitCommit?: string;
  sourceLabel?: string;
  changes: ChangeEntry[];
  web?: StoredWebArtifact;
  apk?: StoredApkArtifact;
}

export interface CatalogueGame {
  slug: string;
  name: string;
  status: string;
  packageName?: string;
  issueUrl?: string;
  versions: CatalogueVersion[];
}

export interface Catalogue {
  games: CatalogueGame[];
}
