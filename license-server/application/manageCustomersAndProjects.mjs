// Application Use Case: Manage Customers & SCADA Project Build Registrations.
// Pure orchestration over domain contracts + repository port. ZERO HTTP, ZERO SQL.

import {
  validateCreateCustomerInput,
  validateRegisterProjectInput,
} from '../domain/contracts.mjs';
import { notFound } from '../domain/errors.mjs';

export function createCustomerAndProjectUseCases({ repository, clock }) {
  async function createCustomer(rawInput, actor = 'admin') {
    const input = validateCreateCustomerInput(rawInput);
    const nowIso = clock.nowIso();
    return repository.withTransaction(async (tx) => {
      const customer = await tx.createCustomer(input);
      await tx.appendAuditLog({
        eventType: 'CUSTOMER_CREATED',
        severity: 'info',
        actor,
        details: { customerId: customer.customerId, customerCode: customer.customerCode },
        createdAt: nowIso,
      });
      return customer;
    });
  }

  async function listCustomers() {
    return repository.listCustomers();
  }

  async function registerProject(rawInput, actor = 'admin') {
    const input = validateRegisterProjectInput(rawInput);
    const nowIso = clock.nowIso();
    return repository.withTransaction(async (tx) => {
      const customer = await tx.getCustomerById(input.customerId);
      if (!customer) {
        throw notFound('CUSTOMER_NOT_FOUND', `Customer "${input.customerId}" does not exist.`);
      }
      const project = await tx.upsertProject(input);
      await tx.appendAuditLog({
        eventType: 'PROJECT_REGISTERED',
        severity: 'info',
        projectId: project.projectId,
        actor,
        details: {
          customerId: project.customerId,
          projectName: project.projectName,
          defaultTagLimit: project.defaultTagLimit,
          latestBuildId: project.latestBuildId,
        },
        createdAt: nowIso,
      });
      return project;
    });
  }

  async function getProject(projectId) {
    const project = await repository.getProjectById(projectId);
    if (!project) {
      throw notFound('PROJECT_NOT_FOUND', `Project "${projectId}" does not exist.`);
    }
    return project;
  }

  return Object.freeze({
    createCustomer,
    listCustomers,
    registerProject,
    getProject,
  });
}
