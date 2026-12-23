-- AlterTable
ALTER TABLE "Group" ADD COLUMN     "settleCurrency" TEXT,
ADD COLUMN     "settleRate" DECIMAL(18,8);

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "paidAmount" DECIMAL(20,2),
ADD COLUMN     "paidCurrency" TEXT,
ADD COLUMN     "paidRate" DECIMAL(18,8);
