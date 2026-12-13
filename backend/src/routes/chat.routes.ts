import { Router } from "express";
import { chatController } from "../controllers/chat.controller";
import { validate } from "../middleware/validate";
import { chatRequestSchema } from "../types/chat";
import { requireAuth } from "../middleware/authenticate";
import { chatRateLimit } from "../middleware/rateLimits";

export const chatRouter = Router();

/**
 * @openapi
 * /chat:
 *   post:
 *     summary: Send a message to the Universal Gaming Knowledge Agent
 *     description: Repeated requests with the same Idempotency-Key and normalized payload replay the stored result.
 *     tags: [Chat]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         required: false
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [message]
 *             properties:
 *               message:
 *                 type: string
 *                 example: What is the maximum level in Dark Souls III?
 *               conversationId:
 *                 type: string
 *                 format: uuid
 *                 description: Omit to start a new conversation.
 *     responses:
 *       200:
 *         description: The assistant's reply
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     message: { type: string }
 *                     model: { type: string }
 *                     provider: { type: string }
 *                     conversationId: { type: string, format: uuid }
 *                     knowledge:
 *                       type: object
 *                       properties:
 *                         status:
 *                           type: string
 *                           enum: [skipped, retrieved, no-match, unavailable]
 *                         sources:
 *                           type: array
 *                           items:
 *                             type: object
 *                             properties:
 *                               title: { type: string }
 *                               gameSlug: { type: string }
 *                               category: { type: string }
 *                               content: { type: string }
 *                               score:
 *                                 type: number
 *                                 description: Qdrant similarity score, not a confidence percentage
 *                               chunkIndex: { type: integer }
 *       202:
 *         description: A matching submission is still in progress
 *       409:
 *         description: Idempotency conflict or an incomplete submission
 *                     toolsUsed:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           name: { type: string }
 *                           succeeded: { type: boolean }
 *       400:
 *         description: Validation error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       401:
 *         description: Missing, invalid, or expired bearer token
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       429:
 *         description: Chat rate limit exceeded
 *       404:
 *         description: conversationId does not exist
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       502:
 *         description: The AI provider failed or is unavailable
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       503:
 *         description: AI chat is not configured on this server
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       504:
 *         description: The AI provider timed out
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *
 * /chat/stream:
 *   post:
 *     summary: Stream a chat reply using server-sent events
 *     description: Emits accepted, delta, then done events on success; emits an error event if generation fails. Completed requests replay stored content.
 *     tags: [Chat]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         required: false
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [message]
 *             properties:
 *               message: { type: string }
 *               conversationId: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Server-sent events containing the progressive reply
 *         content:
 *           text/event-stream:
 *             schema:
 *               type: string
 *       202:
 *         description: A matching submission is still in progress
 *       409:
 *         description: Idempotency conflict or an incomplete submission
 *       400:
 *         description: Validation error
 *       401:
 *         description: Missing, invalid, or expired bearer token
 *       429:
 *         description: Chat rate limit exceeded
 *       404:
 *         description: conversationId does not exist
 */
chatRouter.post(
	"/",
	requireAuth,
	chatRateLimit,
	validate(chatRequestSchema, "body"),
	chatController.sendMessage
);

chatRouter.post(
  "/stream",
  requireAuth,
  chatRateLimit,
  validate(chatRequestSchema, "body"),
  chatController.streamMessage
);
