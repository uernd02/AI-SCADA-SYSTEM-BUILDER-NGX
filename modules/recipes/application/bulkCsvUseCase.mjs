// Application use-case: WinCC-style Bulk CSV Data-Record Export & Import.
// Depends ONLY on pure domain logic and injected repository / port / helper contracts.

import { validateRecipePayload } from '../domain.mjs';
import { exportDataRecordsCsv, parseDataRecordsCsv } from '../domain/csvDataRecordsDomain.mjs';

function safeFileSlug(value) {
  const cleaned = String(value || 'template')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'template';
}

/**
 * Create the bulk CSV import/export use-case handlers.
 */
export function createBulkCsvUseCase({ repository, ports, helpers }) {
  const {
    createError,
    randomId,
    runInTx,
    requirePermission,
    requireProjectId,
    guardPayloadInput,
    collectTagsContext,
    assertTemplateTagsEntitledAndWritable,
  } = helpers;

  function exportTemplateRecordsCsv(projectId, templateId, auth = {}) {
    requirePermission(auth, 'read');
    const pid = requireProjectId(projectId);
    const tid = String(templateId || '').trim();

    const template = repository.getTemplate(pid, tid);
    if (!template) {
      throw createError(404, `Recipe template "${tid}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }

    const recipes = repository.listRecipes(pid, { templateId: tid });
    const csv = exportDataRecordsCsv(template, recipes);

    return {
      ok: true,
      csv,
      filenameSlug: safeFileSlug(template.name),
      count: recipes.length,
    };
  }

  async function importTemplateRecordsCsv(projectId, templateId, payload = {}, auth = {}) {
    const { actor, role } = requirePermission(auth, 'import_recipe');
    guardPayloadInput(payload);
    const pid = requireProjectId(projectId ?? payload.projectId);
    const tid = String(templateId || '').trim();

    const template = repository.getTemplate(pid, tid);
    if (!template) {
      throw createError(404, `Recipe template "${tid}" not found.`, { code: 'TEMPLATE_NOT_FOUND' });
    }

    const csvText = payload.csvText;
    const dryRun = payload.dryRun === true;

    const parsed = parseDataRecordsCsv(csvText, template, { maxRows: 500 });
    if (!parsed.ok) {
      throw createError(400, parsed.errors.join(' '), {
        code: 'INVALID_CSV',
        errors: parsed.errors,
      });
    }

    const ctx = await collectTagsContext(pid, { deviceFilter: auth.deviceFilter });
    assertTemplateTagsEntitledAndWritable(ctx, template);

    const validatedRows = [];
    const previewRows = [];
    const rowErrors = [];

    for (let i = 0; i < parsed.rows.length; i++) {
      const row = parsed.rows[i];
      const check = validateRecipePayload(
        {
          name: row.name,
          code: row.code,
          description: row.description,
          notes: row.notes,
          values: row.values,
        },
        template,
        { writableTagMap: ctx.writableTagMap, useDefaults: false, rejectUnknownParams: false }
      );

      if (!check.ok) {
        const msg = `Row ${row.rowNumber} (${row.name || 'unnamed'}): ${check.errors.join(' ')}`;
        rowErrors.push({ rowNumber: row.rowNumber, name: row.name, errors: check.errors, message: msg });
        previewRows.push({
          rowNumber: row.rowNumber,
          name: row.name,
          code: row.code,
          ok: false,
          errors: check.errors,
        });
      } else {
        validatedRows.push({ rowNumber: row.rowNumber, normalized: check.normalized });
        previewRows.push({
          rowNumber: row.rowNumber,
          name: check.normalized.name,
          code: check.normalized.code,
          ok: true,
          valueCount: check.normalized.values.length,
        });
      }
    }

    if (dryRun) {
      return {
        ok: rowErrors.length === 0,
        dryRun: true,
        matchedColumns: parsed.matchedColumns,
        validCount: validatedRows.length,
        errorCount: rowErrors.length,
        previewRows,
        errors: rowErrors,
      };
    }

    if (rowErrors.length > 0) {
      throw createError(
        400,
        `CSV import aborted: ${rowErrors.length} row(s) failed validation. ${rowErrors.map((e) => e.message).slice(0, 5).join(' ')}`,
        {
          code: 'CSV_ROW_VALIDATION_FAILED',
          errors: rowErrors,
          validCount: validatedRows.length,
          errorCount: rowErrors.length,
          previewRows,
        }
      );
    }

    const nowIso = new Date().toISOString();
    const createdRecipes = runInTx(() => {
      const out = [];
      for (let i = 0; i < validatedRows.length; i++) {
        const norm = validatedRows[i].normalized;
        const rec = repository.createRecipe({
          id: randomId(),
          projectId: pid,
          templateId: template.id,
          name: norm.name,
          code: norm.code,
          autoVersion: true,
          status: 'DRAFT',
          description: norm.description,
          notes: norm.notes || `Imported via bulk CSV into "${template.name}".`,
          parentRecipeId: null,
          createdBy: actor,
          updatedBy: actor,
          approvedBy: null,
          approvedAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          values: norm.values,
        });
        out.push(rec);
      }
      return out;
    });

    ports.audit.emit(pid, {
      category: 'CONFIG',
      action: 'RECIPE_BULK_CSV_IMPORTED',
      severity: 'INFO',
      actor,
      target: template.name,
      detail: `Imported ${createdRecipes.length} DRAFT recipe(s) from CSV into template "${template.name}"`,
      metadata: {
        templateId: template.id,
        importedCount: createdRecipes.length,
        matchedColumns: parsed.matchedColumns,
        role,
      },
    });

    return {
      ok: true,
      dryRun: false,
      importedCount: createdRecipes.length,
      matchedColumns: parsed.matchedColumns,
      recipes: createdRecipes,
    };
  }

  return {
    exportTemplateRecordsCsv,
    importTemplateRecordsCsv,
  };
}
