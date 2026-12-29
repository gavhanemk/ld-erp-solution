# One requisition, a status on each material — Implementation Plan (part 3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Approve, keep waiting or refuse each material on the same requisition, SAP-style, with the store working only on approved materials.
**Architecture:** `MaterialRequisitionLine.approval` (ApprovalStatus) + decidedBy/At + refuseReason. `approveRequisition` / `refuseRequisition` in `services/requisition.service.ts` decide lines; the header follows (PENDING / APPROVED / REJECTED). Every store path filters or refuses non-approved lines.
**Spec:** `docs/superpowers/specs/2026-12-29-requisition-line-approval-design.md` (Part 3)

## Global Constraints
- Migration `20261229160000_requisition_line_approval`; test copy only; live when the owner says. Existing lines take their requisition's status.
- New lines are written with their approval explicitly (createRequisition PENDING; moved approved quantities APPROVED).

## Review Focus
1. A part-approved requisition is never marked issued in full while a material waits.
2. Issue, scan, reserve, indent and sourcing refuse a waiting or refused line by name.
3. The approvals inbox and the assistant still approve and refuse whole requisitions.
4. Dashboards count part-approved requisitions as waiting for approval.
5. A refused material shows again on the MO as still to ask for.

### Task 1: Server — migration, service, every store path, counts
Check `tools/check-requisition-approve.ts` rewritten: approve all; approve one (other stays waiting on the same requisition, header APPROVED); approve the waiting one later; refuse one with a reason (header stays APPROVED); refuse all (REJECTED); approve less; issue refuses a waiting line (`LINE_NOT_APPROVED`); issuing every approved line while one waits does not mark it issued in full; reserve and plan refuse a waiting line; MO plan does not count a refused line; errors as before plus `NO_REASON`, `NOT_WAITING`.
### Task 2: Screens — list, Approve window (refuse per material), Process window, requisition view and slip, MO requisition status
Browser check with writes caught.
