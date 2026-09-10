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
  game: GameDescriptor;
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

export interface GamesFactoryAabReceipt {
  schemaVersion: 1;
  kind: "games-factory-inspected-android-release-build";
  game: string;
  sourceSha256: string;
  artifact: string;
  artifactSha256: string;
  contractSha256: string;
  package: string;
  versionName: string;
  versionCode: number;
  uploadCertificateSha256: string;
  targetSdk: number;
  pageAlignment: "PAGE_ALIGNMENT_16K";
  elfLoadAlignment16K: true;
  debuggable: false;
  builtAt: string;
  [key: string]: unknown;
}

export interface GamesFactoryPlayCandidateReceipt {
  schemaVersion: 1;
  kind: "games-factory-google-play-candidate";
  buildReceipt: GamesFactoryAabReceipt;
  qualification: Record<string, unknown>;
  qualificationSha256: string;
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

export interface StoredPlayArtifact {
  sha256: string;
  size: number;
  path: string;
  filename: string;
  packageName: string;
  versionName: string;
  versionCode: number;
  uploadCertificateSha256: string;
  contractSha256: string;
  qualificationSha256: string;
  qualificationState: string;
  testerGroup: string;
  track: "alpha";
  releaseStatus: "completed";
  uploadedAt: string;
}

export type PlayPublicationStatus = "queued" | "running" | "succeeded" | "failed";

export interface PlayPublication {
  schemaVersion: 1;
  id: string;
  status: PlayPublicationStatus;
  attempts: number;
  requestedAt: string;
  startedAt?: string;
  leaseExpiresAt?: string;
  completedAt?: string;
  sourceSha256: string;
  artifactSha256: string;
  packageName: string;
  versionName: string;
  versionCode: number;
  track: "alpha";
  releaseStatus: "completed";
  observedVersionCodes?: string[];
  error?: string;
  events: Array<{
    at: string;
    status: PlayPublicationStatus;
    detail?: string;
  }>;
}

export interface CatalogueVersion {
  id: string;
  sourceSha256: string;
  version: string;
  versionCode: number;
  builtAt: string;
  web?: StoredWebArtifact;
  apk?: StoredApkArtifact;
  playArtifact?: StoredPlayArtifact;
  playPublication?: PlayPublication;
  playEligible: boolean;
  playEligibilityReason?: string;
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
