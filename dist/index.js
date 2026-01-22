"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const dotenv_1 = __importDefault(require("dotenv"));
const client_1 = require("@prisma/client");
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const zod_1 = require("zod");
dotenv_1.default.config();
const app = (0, express_1.default)();
const prisma = new client_1.PrismaClient();
const PORT = process.env.PORT || 4000;
const SECRET_KEY = process.env.JWT_SECRET || 'secret';
app.use((0, cors_1.default)());
app.use(express_1.default.json());
// Auth Routes
const registerSchema = zod_1.z.object({
    name: zod_1.z.string(),
    email: zod_1.z.string().email(),
    password: zod_1.z.string().min(6),
});
app.post('/auth/register', async (req, res) => {
    try {
        const { name, email, password } = registerSchema.parse(req.body);
        const existingUser = await prisma.user.findUnique({ where: { email } });
        if (existingUser) {
            res.status(400).json({ message: 'User already exists' });
            return;
        }
        const hashedPassword = await bcryptjs_1.default.hash(password, 10);
        const user = await prisma.user.create({
            data: { name, email, password: hashedPassword },
        });
        const token = jsonwebtoken_1.default.sign({ userId: user.id }, SECRET_KEY, { expiresIn: '1h' });
        res.json({ token, user: { id: user.id, name: user.name, email: user.email, balance: user.balance } });
    }
    catch (error) {
        res.status(400).json({ error: 'Registration failed' });
    }
});
app.post('/auth/login', async (req, res) => {
    try {
        const { email, password } = req.body;
        const user = await prisma.user.findUnique({ where: { email } });
        if (!user || !(await bcryptjs_1.default.compare(password, user.password))) {
            res.status(401).json({ message: 'Invalid credentials' });
            return;
        }
        const token = jsonwebtoken_1.default.sign({ userId: user.id }, SECRET_KEY, { expiresIn: '1h' });
        res.json({ token, user: { id: user.id, name: user.name, email: user.email, balance: user.balance } });
    }
    catch (error) {
        res.status(500).json({ error: 'Login failed' });
    }
});
// Middleware
const authenticate = (req, res, next) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token)
        return res.status(401).json({ message: 'Unauthorized' });
    jsonwebtoken_1.default.verify(token, SECRET_KEY, (err, decoded) => {
        if (err)
            return res.status(401).json({ message: 'Invalid token' });
        req.userId = decoded.userId;
        next();
    });
};
// Transfer Route
app.post('/transfer', authenticate, async (req, res) => {
    const { recipientEmail, amount } = req.body;
    const senderId = req.userId;
    const transferAmount = parseFloat(amount);
    if (transferAmount <= 0) {
        return res.status(400).json({ message: 'Invalid amount' });
    }
    try {
        await prisma.$transaction(async (tx) => {
            const sender = await tx.user.findUnique({ where: { id: senderId } });
            if (!sender || parseFloat(sender.balance.toString()) < transferAmount) {
                throw new Error('Insufficient funds');
            }
            const recipient = await tx.user.findUnique({ where: { email: recipientEmail } });
            if (!recipient) {
                throw new Error('Recipient not found');
            }
            await tx.user.update({
                where: { id: senderId },
                data: { balance: { decrement: transferAmount } },
            });
            await tx.user.update({
                where: { id: recipient.id },
                data: { balance: { increment: transferAmount } },
            });
            await tx.transaction.create({
                data: {
                    amount: transferAmount,
                    senderId,
                    receiverId: recipient.id,
                    reference: `TRX-${Date.now()}`,
                    status: 'success',
                },
            });
        });
        res.json({ message: 'Transfer successful' });
    }
    catch (error) {
        res.status(400).json({ message: error.message });
    }
});
app.get('/user/balance', authenticate, async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: req.userId } });
    res.json({ balance: user?.balance });
});
// Paystack Webhook (Mock)
app.post('/paystack/webhook', async (req, res) => {
    // In a real app, verify signature and update user balance
    res.sendStatus(200);
});
app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
