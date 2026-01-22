import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();

async function check() {
    const txCount = await prisma.transaction.count();
    console.log('Total transactions:', txCount);
    const tx = await prisma.transaction.findFirst({
        orderBy: { id: 'desc' }
    });
    console.log('Latest transaction:', tx);
    process.exit(0);
}

check();
