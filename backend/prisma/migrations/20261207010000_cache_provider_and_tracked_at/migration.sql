-- DropIndex
DROP INDEX "summary_cache_from_hash_to_hash_key";

-- AlterTable
ALTER TABLE "competitors" ADD COLUMN "tracked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Backfill tracked_at for any existing competitors so current tracking sessions remain visible
UPDATE "competitors" SET "tracked_at" = "created_at";

-- CreateIndex
CREATE UNIQUE INDEX "summary_cache_from_hash_to_hash_provider_model_key" ON "summary_cache"("from_hash", "to_hash", "provider", "model");
