-- Batch 6 (audit P6): overview tiles are rebuilt only when a native tile under them changed.
-- version is bumped by the paint path; renderedVersion is the version the stored image came from.
ALTER TABLE `OverviewTile`
  ADD COLUMN `version` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `renderedVersion` INTEGER NOT NULL DEFAULT 0;
