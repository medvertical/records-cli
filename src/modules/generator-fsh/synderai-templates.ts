export const SYNDERAI_REPOSITORY = 'https://github.com/hl7-eu/SYNDERAI';
export const SYNDERAI_PUBLIC_SOURCE_COMMIT = '5fc68bc034d5bf6341b328ae769010254b0c5c76';
export const SYNDERAI_GENERATOR_ROOT = 'SYNDERAI-WORKBENCH/SYNTHETIC-INSTANCE-GENERATION';

export type SynderaiArtifactKind = 'EPS' | 'LAB' | 'HDR';

export interface SynderaiTemplateCatalogEntry {
  readonly templatePath: string;
  readonly role: 'primary' | 'partial' | 'policy';
  readonly instanceOf: readonly string[];
  readonly resourceTypes: readonly string[];
  readonly profileCanonicals: readonly string[];
  readonly profileAliases: readonly string[];
  readonly fshInstancePrefixes: readonly string[];
  readonly artifacts: readonly SynderaiArtifactKind[];
  readonly sections: readonly string[];
  readonly getters: readonly string[];
  readonly pathHints: readonly string[];
}

type CatalogRow = readonly [
  templatePath: string, role: SynderaiTemplateCatalogEntry['role'],
  instanceOf: readonly string[], resourceTypes: readonly string[],
  profileCanonicals: readonly string[], profileAliases: readonly string[],
  fshInstancePrefixes: readonly string[], artifacts: readonly SynderaiArtifactKind[],
  sections: readonly string[], getters: readonly string[], pathHints: readonly string[],
];

const ROWS: readonly CatalogRow[] = [
  ['twig/templates/bundle-eu-eps.fsh.twig', 'primary', ['BundleEuEps'], ['Bundle'],
    ['http://hl7.eu/fhir/eps/StructureDefinition/bundle-eu-eps', 'http://hl7.eu/fhir/eps/StructureDefinition/Bundle-eu-eps'],
    ['Bundle-eu-eps', 'bundle-eu-eps', 'BundleEuEps'], ['Instance-Bundle-'], ['EPS'], [], [],
    ['Bundle.type', 'Bundle.identifier', 'Bundle.entry', 'Bundle.meta']],
  ['twig/templates/bundle-eu-hdr.fsh.twig', 'primary', ['BundleEuHdr'], ['Bundle'],
    ['http://hl7.eu/fhir/hdr/StructureDefinition/bundle-eu-hdr', 'http://hl7.eu/fhir/hdr/StructureDefinition/Bundle-eu-hdr'],
    ['Bundle-eu-hdr', 'bundle-eu-hdr', 'BundleEuHdr'], ['Instance-Bundle-'], ['HDR'], ['sections/hdr.php'],
    ['getters/inpatientencounters.php'], ['Bundle.type', 'Bundle.identifier', 'Bundle.entry', 'Bundle.meta']],
  ['twig/templates/bundle-lab-report-eu.fsh.twig', 'primary', ['BundleLabReportEu'], ['Bundle'],
    ['http://hl7.eu/fhir/laboratory/StructureDefinition/Bundle-eu-lab', 'http://hl7.eu/fhir/laboratory/StructureDefinition/bundle-eu-lab'],
    ['Bundle-eu-lab', 'bundle-eu-lab', 'BundleLabReportEu', 'bundle-lab-report-eu'], ['Instance-Bundle-'], ['LAB'],
    ['sections/labobservation.php'], ['getters/labobservations.php'], ['Bundle.type', 'Bundle.identifier', 'Bundle.entry', 'Bundle.meta']],
  ['twig/templates/composition-eu-eps.fsh.twig', 'primary', ['CompositionEuEps'], ['Composition'],
    ['http://hl7.eu/fhir/eps/StructureDefinition/composition-eu-eps'],
    ['Composition-eu-eps', 'composition-eu-eps', 'CompositionEuEps'], ['Instance-Composition-'], ['EPS'],
    ['sections/allergyintolerance.php', 'sections/condition.php', 'sections/device.php', 'sections/immunization.php',
      'sections/medication.php', 'sections/pregnancy.php', 'sections/procedure.php', 'sections/recentlabobservationEPS.php',
      'sections/researchstudyandsubject.php', 'sections/vitalsign.php'],
    [], ['Composition.section', 'Composition.title', 'Composition.status', 'Composition.type']],
  ['twig/templates/composition-eu-hdr.fsh.twig', 'primary', ['CompositionEuHdr'], ['Composition'],
    ['http://hl7.eu/fhir/hdr/StructureDefinition/composition-eu-hdr'],
    ['Composition-eu-hdr', 'composition-eu-hdr', 'CompositionEuHdr'], ['Instance-Composition-'], ['HDR'],
    ['sections/hdr.php'], ['getters/inpatientencounters.php'], ['Composition.section', 'Composition.encounter', 'Composition.status']],
  ['twig/templates/composition-lab-report-eu.fsh.twig', 'primary', ['CompositionLabReportEu'], ['Composition'],
    ['http://hl7.eu/fhir/laboratory/StructureDefinition/Composition-eu-lab'],
    ['Composition-eu-lab', 'CompositionLabReportEu', 'composition-lab-report-eu'], ['Instance-Composition-'], ['LAB'],
    ['sections/labobservation.php'], ['getters/labobservations.php'], ['Composition.section', 'Composition.status', 'Composition.category']],
  ['twig/templates/patient-eps.fsh.twig', 'primary', ['PatientEuEps'], ['Patient'],
    ['http://hl7.eu/fhir/eps/StructureDefinition/patient-eu-eps'],
    ['Patient-eu-eps', 'patient-eu-eps', 'PatientEuEps', 'patient-eps'], ['Instance-Patient-'], ['EPS'], [], [],
    ['Patient.extension', 'Patient.name', 'Patient.identifier', 'Patient.birthDate']],
  ['twig/templates/patient-eu-core.fsh.twig', 'primary', ['PatientEuCore'], ['Patient'],
    ['http://hl7.eu/fhir/base/StructureDefinition/patient-eu-core', 'http://hl7.eu/fhir/base/StructureDefinition/patient-eu'],
    ['Patient-eu-core', 'patient-eu-core', 'PatientEuCore', 'Patient-eu'], ['Instance-Patient-'], ['HDR', 'LAB'], [], [],
    ['Patient.extension', 'Patient.name', 'Patient.identifier', 'Patient.address']],
  ['twig/templates/allergy-intolerance-eu-core.fsh.twig', 'primary', ['AllergyIntoleranceEuCore'], ['AllergyIntolerance'],
    ['http://hl7.eu/fhir/base/StructureDefinition/allergyIntolerance-eu-core', 'http://hl7.eu/fhir/eps/StructureDefinition/allergyintolerance-obl-eu-eps', 'http://hl7.eu/fhir/hdr/StructureDefinition/allergyIntolerance-eu-hdr'],
    ['AllergyIntoleranceEuCore', 'allergy-intolerance-eu-core', 'AllergyIntolerance-eu-core'], ['Instance-AllergyIntolerance-'], ['EPS', 'HDR'],
    ['sections/allergyintolerance.php'], ['getters/allergiesintolerances.php'], ['AllergyIntolerance.onsetDateTime', 'AllergyIntolerance.clinicalStatus', 'AllergyIntolerance.code']],
  ['twig/templates/careplan.fsh.twig', 'primary', ['CarePlan', 'Goal'], ['CarePlan', 'Goal'],
    ['http://hl7.eu/fhir/hdr/StructureDefinition/carePlan-eu-hdr'], ['CarePlan', 'Goal', 'carePlan-eu-hdr'],
    ['Instance-CarePlan-', 'Instance-Goal-'], ['EPS', 'HDR'], ['sections/careplan.php', 'sections/hdr.php'],
    ['getters/careplans.php'], ['CarePlan.activity', 'CarePlan.goal', 'Goal.description']],
  ['twig/templates/condition-eps.fsh.twig', 'primary', ['ConditionOblEuEps'], ['Condition'],
    ['http://hl7.eu/fhir/eps/StructureDefinition/condition-obl-eu-eps', 'http://hl7.eu/fhir/eps/StructureDefinition/condition-eu-eps'],
    ['ConditionOblEuEps', 'Condition-obl-eu-eps', 'Condition-eu-eps', 'condition-eps'], ['Instance-Condition-'], ['EPS'],
    ['sections/condition.php'], ['getters/conditions.php'], ['Condition.clinicalStatus', 'Condition.onsetDateTime', 'Condition.code']],
  ['twig/templates/condition-eu.fsh.twig', 'primary', ['ConditionEuCore'], ['Condition'],
    ['http://hl7.eu/fhir/base/StructureDefinition/condition-eu-core', 'http://hl7.eu/fhir/hdr/StructureDefinition/condition-eu-hdr'],
    ['ConditionEuCore', 'Condition-eu-core', 'Condition-eu-hdr', 'condition-eu'], ['Instance-Condition-'], ['HDR'],
    ['sections/hdr.php'], ['getters/conditions.php'], ['Condition.clinicalStatus', 'Condition.verificationStatus', 'Condition.onsetDateTime']],
  ['twig/templates/device-and-provenance.fsh.twig', 'primary', ['Device', 'Provenance'], ['Device', 'Provenance'],
    [], ['Device', 'Provenance', 'device-and-provenance'], ['Instance-Device-', 'Instance-Provenance-'], ['EPS', 'LAB', 'HDR'],
    [], [], ['Provenance.target', 'Provenance.agent', 'Device.deviceName']],
  ['twig/templates/device-use-eps.fsh.twig', 'primary', ['DeviceEuEps', 'DeviceUseStatementEuEps'], ['Device', 'DeviceUseStatement'],
    ['http://hl7.eu/fhir/eps/StructureDefinition/device-eu-eps', 'http://hl7.eu/fhir/eps/StructureDefinition/deviceUseStatement-eu-eps'],
    ['DeviceEuEps', 'DeviceUseStatementEuEps', 'device-use-eps', 'DeviceUseStatement-eu-eps'], ['Instance-DeviceUse-', 'Instance-Device-'], ['EPS'],
    ['sections/device.php'], ['getters/devices.php', 'getters/uditest.php'], ['DeviceUseStatement.timing', 'DeviceUseStatement.device', 'Device.udiCarrier']],
  ['twig/templates/diagnostic-report-lab-eu.fsh.twig', 'primary', ['DiagnosticReportLabEu'], ['DiagnosticReport'],
    ['http://hl7.eu/fhir/laboratory/StructureDefinition/DiagnosticReport-eu-lab'],
    ['DiagnosticReportLabEu', 'DiagnosticReport-eu-lab', 'diagnostic-report-lab-eu'], ['Instance-DiagnosticReport-'], ['LAB'],
    ['sections/labobservation.php'], ['getters/labobservations.php'], ['DiagnosticReport.result', 'DiagnosticReport.specimen', 'DiagnosticReport.code']],
  ['twig/templates/encounter-eu-hdr.fsh.twig', 'primary', ['EncounterEuHdr'], ['Encounter'],
    ['http://hl7.eu/fhir/hdr/StructureDefinition/encounter-eu-hdr'], ['EncounterEuHdr', 'Encounter-eu-hdr', 'encounter-eu-hdr'],
    ['Instance-Encounter-'], ['HDR'], ['sections/hdr.php'], ['getters/inpatientencounters.php', 'getters/encounters.php'],
    ['Encounter.status', 'Encounter.class', 'Encounter.period', 'Encounter.hospitalization']],
  ['twig/templates/familyhistory.fsh.twig', 'primary', ['FamilyMemberHistoryEuHdr'], ['FamilyMemberHistory'],
    ['http://hl7.eu/fhir/hdr/StructureDefinition/familyMemberHistory-eu-hdr'],
    ['FamilyMemberHistoryEuHdr', 'familyMemberHistory-eu-hdr', 'familyhistory'], ['Instance-FamilyMemberHistory-'], ['HDR'],
    ['sections/hdr.php'], [], ['FamilyMemberHistory.status', 'FamilyMemberHistory.relationship', 'FamilyMemberHistory.condition']],
  ['twig/templates/immunization-ips.fsh.twig', 'primary', ['ImmunizationEuCore'], ['Immunization'],
    ['http://hl7.eu/fhir/base/StructureDefinition/immunization-eu-core', 'http://hl7.eu/fhir/eps/StructureDefinition/immunization-obl-eu-eps', 'http://hl7.eu/fhir/hdr/StructureDefinition/immunization-eu-hdr'],
    ['ImmunizationEuCore', 'immunization-eu-core', 'immunization-ips'], ['Instance-Immunization-'], ['EPS', 'HDR'],
    ['sections/immunization.php'], ['getters/immunizations.php'], ['Immunization.vaccineCode', 'Immunization.occurrenceDateTime', 'Immunization.status']],
  ['twig/templates/immunizationrecommendation.fsh.twig', 'primary', ['ImmunizationRecommendation'], ['ImmunizationRecommendation'],
    ['http://hl7.eu/fhir/hdr/StructureDefinition/immunizationRecommendation-eu-hdr'],
    ['ImmunizationRecommendation', 'immunizationrecommendation'], ['Instance-ImmunRecommendation-'], ['EPS', 'HDR'],
    ['sections/careplan.php'], ['getters/careplans.php'], ['ImmunizationRecommendation.recommendation']],
  ['twig/templates/medicationstatement-eu-core.fsh.twig', 'primary', ['MedicationStatementEuCore', 'MedicationEuCore'], ['MedicationStatement', 'Medication'],
    ['http://hl7.eu/fhir/base/StructureDefinition/medicationStatement-eu-core', 'http://hl7.eu/fhir/base/StructureDefinition/medication-eu-core', 'http://hl7.eu/fhir/hdr/StructureDefinition/medicationStatement-eu-hdr', 'http://hl7.eu/fhir/hdr/StructureDefinition/medication-eu-hdr'],
    ['MedicationStatementEuCore', 'MedicationEuCore', 'MedicationStatement-eu-core', 'medicationstatement-eu-core'], ['Instance-MedicationStatement-', 'Instance-Medication-'], ['HDR'],
    ['sections/hdr.php'], ['getters/medications.php'], ['MedicationStatement.medication', 'MedicationStatement.effective', 'Medication.code']],
  ['twig/templates/medicationstatement-eu-eps.fsh.twig', 'primary', ['MedicationStatementEuEps', 'MedicationEuCore'], ['MedicationStatement', 'Medication'],
    ['http://hl7.eu/fhir/eps/StructureDefinition/medicationStatement-eu-eps', 'http://hl7.eu/fhir/eps/StructureDefinition/MedicationStatement-eu-eps', 'http://hl7.eu/fhir/eps/StructureDefinition/medication-obl-eu-eps'],
    ['MedicationStatementEuEps', 'MedicationStatement-eu-eps', 'medicationStatement-eu-eps', 'medicationstatement-eu-eps'], ['Instance-MedicationStatement-', 'Instance-Medication-'], ['EPS'],
    ['sections/medication.php'], ['getters/medications.php'], ['MedicationStatement.medication', 'MedicationStatement.effective', 'MedicationStatement.dosage']],
  ['twig/templates/observation-medical-test-result-eu.fsh.twig', 'primary', ['MedicalTestResultEuCore'], ['Observation'],
    ['http://hl7.eu/fhir/base/StructureDefinition/medicalTestResult-eu-core'],
    ['MedicalTestResultEuCore', 'medicalTestResult-eu-core', 'observation-medical-test-result-eu'], ['Instance-Observation-'], ['EPS', 'LAB', 'HDR'],
    ['sections/recentlabobservationEPS.php', 'sections/labobservation.php', 'sections/hdr.php'],
    ['getters/labobservations.php', 'getters/validlabcodes.php'], ['Observation.valueQuantity', 'Observation.referenceRange', 'Observation.interpretation']],
  ['twig/templates/observation-medical-test-body.fsh.twig', 'partial', ['MedicalTestResultEuCore', 'ObservationResultsLaboratoryEu'], ['Observation'],
    [], ['observation-medical-test-body'], ['Instance-Observation-'], ['EPS', 'LAB', 'HDR'],
    ['sections/recentlabobservationEPS.php', 'sections/labobservation.php'], ['getters/labobservations.php', 'getters/validlabcodes.php'],
    ['Observation.valueQuantity', 'Observation.referenceRange', 'Observation.code']],
  ['twig/templates/observation-pregnancy-status-uv-ips.fsh.twig', 'primary', ['ObservationPregnancyStatusUvIps'], ['Observation'],
    ['http://hl7.eu/fhir/eps/StructureDefinition/observation-pregnancy-status-eu-ips', 'http://hl7.org/fhir/uv/ips/StructureDefinition/Observation-pregnancy-status-uv-ips'],
    ['ObservationPregnancyStatusUvIps', 'observation-pregnancy-status-uv-ips', 'observation-pregnancy-status-eu-ips'], ['Instance-Observation-'], ['EPS'],
    ['sections/pregnancy.php'], ['getters/pregnancies.php'], ['Observation.valueCodeableConcept', 'Observation.code']],
  ['twig/templates/observation-resultslab-eu-lab.fsh.twig', 'primary', ['ObservationResultsLaboratoryEu'], ['Observation'],
    ['http://hl7.eu/fhir/laboratory/StructureDefinition/Observation-resultslab-eu-lab'],
    ['ObservationResultsLaboratoryEu', 'Observation-resultslab-eu-lab', 'Observation-results-laboratory-eu-lab', 'observation-resultslab-eu-lab'], ['Instance-Observation-'], ['LAB'],
    ['sections/labobservation.php'], ['getters/labobservations.php', 'getters/validlabcodes.php'],
    ['Observation.category', 'Observation.valueQuantity', 'Observation.referenceRange', 'Observation.specimen']],
  ['twig/templates/observation-tobaccouse.fsh.twig', 'primary', ['Observation'], ['Observation'],
    [], ['observation-tobaccouse'], ['Instance-Observation-'], ['HDR'], ['sections/hdr.php'], [],
    ['Observation.category', 'Observation.code', 'Observation.valueCodeableConcept']],
  ['twig/templates/procedure-eu.fsh.twig', 'primary', ['ProcedureEuCore'], ['Procedure'],
    ['http://hl7.eu/fhir/base/StructureDefinition/procedure-eu-core', 'http://hl7.eu/fhir/eps/StructureDefinition/procedure-eu-eps'],
    ['ProcedureEuCore', 'procedure-eu-core', 'procedure-eu-eps', 'procedure-eu'], ['Instance-Procedure-'], ['EPS', 'HDR'],
    ['sections/procedure.php', 'sections/hdr.php'], ['getters/procedures.php'], ['Procedure.performedDateTime', 'Procedure.code', 'Procedure.status']],
  ['twig/templates/provider-as-hospital.fsh.twig', 'primary', ['PractitionerRoleEuCore', 'PractitionerEuCore', 'OrganizationEuCore'],
    ['PractitionerRole', 'Practitioner', 'Organization'],
    ['http://hl7.eu/fhir/base/StructureDefinition/practitionerRole-eu-core', 'http://hl7.eu/fhir/base/StructureDefinition/practitioner-eu-core', 'http://hl7.eu/fhir/base/StructureDefinition/organization-eu-core'],
    ['PractitionerRoleEuCore', 'PractitionerEuCore', 'OrganizationEuCore', 'provider-as-hospital'],
    ['Instance-PractitionerRole-', 'Instance-Practitioner-', 'Instance-Organization-'], ['HDR'], [], ['getters/providers.php'],
    ['PractitionerRole.organization', 'Organization.name', 'Practitioner.name']],
  ['twig/templates/provider-as-laboratory.fsh.twig', 'primary', ['PractitionerRoleEu', 'PractitionerEu', 'OrganizationEu'],
    ['PractitionerRole', 'Practitioner', 'Organization'],
    ['http://hl7.eu/fhir/base/StructureDefinition/practitionerRole-eu', 'http://hl7.eu/fhir/base/StructureDefinition/practitioner-eu', 'http://hl7.eu/fhir/base/StructureDefinition/organization-eu'],
    ['PractitionerRoleEu', 'PractitionerEu', 'OrganizationEu', 'provider-as-laboratory'],
    ['Instance-PractitionerRole-', 'Instance-Practitioner-', 'Instance-Organization-'], ['LAB'], [], ['getters/providers.php'],
    ['PractitionerRole.practitioner', 'PractitionerRole.organization']],
  ['twig/templates/provider-as-primarycarephysician-eps.fsh.twig', 'primary', ['PractitionerRoleEuCore', 'OrganizationEuCore', 'PractitionerEuCore'],
    ['PractitionerRole', 'Organization', 'Practitioner'],
    ['http://hl7.eu/fhir/eps/StructureDefinition/practitionerrole-obl-eu-eps', 'http://hl7.eu/fhir/eps/StructureDefinition/practitioner-obl-eu-eps', 'http://hl7.eu/fhir/eps/StructureDefinition/organization-obl-eu-eps'],
    ['provider-as-primarycarephysician-eps', 'practitionerrole-obl-eu-eps'],
    ['Instance-PractitionerRole-', 'Instance-Organization-', 'Instance-Practitioner-'], ['EPS'], [], ['getters/providers.php'],
    ['PractitionerRole.practitioner', 'PractitionerRole.organization', 'Organization.telecom']],
  ['twig/templates/provider-as-requester-eu-lab.fsh.twig', 'primary', ['PractitionerRoleEu', 'OrganizationEu'],
    ['PractitionerRole', 'Organization'], [], ['provider-as-requester-eu-lab'],
    ['Instance-PractitionerRole-', 'Instance-Organization-'], ['LAB'], [], ['getters/providers.php'],
    ['PractitionerRole.organization', 'Organization.name']],
  ['twig/templates/research-study-and-subject-eps.fsh.twig', 'primary', ['ResearchStudy', 'ResearchSubject'], ['ResearchStudy', 'ResearchSubject'],
    [], ['ResearchStudy', 'ResearchSubject', 'research-study-and-subject-eps'], ['Instance-ResearchStudy-', 'Instance-ResearchSubject-'], ['EPS'],
    ['sections/researchstudyandsubject.php'], [], ['ResearchStudy.category', 'ResearchStudy.phase', 'ResearchSubject.study']],
  ['twig/templates/servicerequest-eu-lab.fsh.twig', 'primary', ['ServiceRequestLabEu'], ['ServiceRequest'],
    ['http://hl7.eu/fhir/laboratory/StructureDefinition/ServiceRequest-eu-lab'],
    ['ServiceRequestLabEu', 'ServiceRequest-eu-lab', 'servicerequest-eu-lab'], ['Instance-ServiceRequest-'], ['LAB'], [],
    ['getters/labobservations.php'], ['ServiceRequest.code', 'ServiceRequest.reasonCode', 'ServiceRequest.specimen']],
  ['twig/templates/socialhistory.fsh.twig', 'primary', ['Observation'], ['Observation'], [], ['socialhistory'], ['Instance-Observation-'], ['HDR'],
    ['sections/hdr.php'], [], ['Observation.category', 'Observation.code', 'Observation.valueCodeableConcept']],
  ['twig/templates/specimen-eu-lab.fsh.twig', 'primary', ['SpecimenEu'], ['Specimen'],
    ['http://hl7.eu/fhir/laboratory/StructureDefinition/Specimen-eu-lab'], ['SpecimenEu', 'Specimen-eu-lab', 'specimen-eu-lab'],
    ['Instance-Specimen-'], ['LAB'], ['sections/labobservation.php'], ['getters/labobservations.php'],
    ['Specimen.type', 'Specimen.collection', 'Specimen.subject']],
  ['twig/templates/synthetic-policy.fsh.twig', 'policy', ['SYNDERAI-SyntheticResource', 'DocumentReference'],
    ['DocumentReference', 'Patient', 'Device', 'Provenance', 'Bundle'], [], ['SYNDERAI-SyntheticResource', 'synthetic-policy'],
    ['DocRef-Synthetic-Data-Policy', 'Patient-example-synth', 'Device-simulator-', 'Provenance-example-synth', 'Bundle-synthetic-showcase'],
    ['EPS', 'LAB', 'HDR'], [], [], ['DocumentReference.content']],
  ['twig/templates/vitalsigns.fsh.twig', 'primary', ['http://hl7.org/fhir/StructureDefinition/vitalsigns'], ['Observation'],
    ['http://hl7.org/fhir/StructureDefinition/vitalsigns', 'http://hl7.org/fhir/StructureDefinition/bp',
      'http://hl7.org/fhir/StructureDefinition/bodyheight', 'http://hl7.org/fhir/StructureDefinition/bodyweight'],
    ['vitalsigns', 'observation-vital-signs'], ['Instance-Observation-'], ['EPS', 'HDR'],
    ['sections/vitalsign.php', 'sections/hdr.php'], ['getters/vitalsigns.php', 'getters/vitalsignscodes.php'],
    ['Observation.component', 'Observation.category', 'Observation.valueQuantity']],
];

export const SYNDERAI_TEMPLATE_CATALOG: readonly SynderaiTemplateCatalogEntry[] = ROWS.map(([
  templatePath, role, instanceOf, resourceTypes, profileCanonicals, profileAliases,
  fshInstancePrefixes, artifacts, sections, getters, pathHints,
]) => ({
  templatePath, role, instanceOf, resourceTypes, profileCanonicals, profileAliases,
  fshInstancePrefixes, artifacts, sections, getters, pathHints,
}));

export interface SynderaiTemplateHintLookup {
  profile?: string;
  resourceType?: string;
  path?: string;
  fshInstanceName?: string;
  fshFile?: string;
  artifact?: SynderaiArtifactKind;
}

export interface SynderaiTemplateHintSummary {
  confidence: 'candidate';
  origin: 'public-source';
  rootCauseConfirmed: false;
  templates: string[];
  getters: string[];
  sections: string[];
  matchReasons: string[];
}

function normalizePath(value: string | undefined): string {
  return value ? value.replace(/\/\*[A-Za-z]+\/[A-Za-z0-9.-]{1,64}\*\//g, '').trim() : '';
}

function inferResourceType(normalizedPath: string, instanceName?: string): string | undefined {
  if (normalizedPath && !/^(?:Bundle\.)?entry\[\d+\]\.resource(?:\.|$)/.test(normalizedPath)) {
    const head = normalizedPath.split('.')[0]?.replace(/\[\d+\]$/, '');
    if (head && /^[A-Z][A-Za-z]+$/.test(head)) return head;
  }
  const match = instanceName?.match(/^Instance-([A-Za-z]+)-/);
  if (!match) return undefined;
  if (match[1] === 'ImmunRecommendation') return 'ImmunizationRecommendation';
  if (match[1] === 'DeviceUse') return 'DeviceUseStatement';
  return match[1];
}

function inferArtifact(profile: string | undefined): SynderaiArtifactKind | undefined {
  const lower = profile?.toLowerCase();
  if (!lower) return undefined;
  if (lower.includes('/eps/') || lower.endsWith('-eps') || lower.includes('eueps')) return 'EPS';
  if (lower.includes('/hdr/') || lower.endsWith('-hdr') || lower.includes('euhdr')) return 'HDR';
  if (lower.includes('/laboratory/') || lower.endsWith('-lab') || lower.includes('labeu')) return 'LAB';
  return undefined;
}

export function findSynderaiTemplateHints(
  input: SynderaiTemplateHintLookup,
  maxTemplates = 4,
): SynderaiTemplateHintSummary | undefined {
  const normalizedPath = normalizePath(input.path);
  const resourceType = input.resourceType?.trim() || inferResourceType(normalizedPath, input.fshInstanceName);
  const profile = input.profile?.trim();
  const profileLower = profile?.toLowerCase();
  const artifact = input.artifact ?? inferArtifact(profile);
  const fshFileLower = input.fshFile?.toLowerCase();
  const scored: Array<{ entry: SynderaiTemplateCatalogEntry; score: number; reasons: string[] }> = [];

  for (const entry of SYNDERAI_TEMPLATE_CATALOG) {
    let score = 0;
    const reasons: string[] = [];
    if (profileLower) {
      const tail = profileLower.split('/').pop() ?? '';
      if (entry.profileCanonicals.some(c => c.toLowerCase() === profileLower)) {
        score += 100;
        reasons.push(`profile-canonical:${profile}`);
      } else if (
        entry.profileAliases.some(a => a.toLowerCase() === profileLower || a.toLowerCase() === tail)
        || entry.instanceOf.some(i => i.toLowerCase() === profileLower || i.toLowerCase() === tail)
        || (tail && entry.profileCanonicals.some(c => c.toLowerCase().split('/').pop() === tail))
      ) {
        score += 90;
        reasons.push(`profile-alias:${profile}`);
      }
    }
    if (input.fshInstanceName && entry.fshInstancePrefixes.some(prefix => input.fshInstanceName!.startsWith(prefix))) {
      score += 35;
      reasons.push(`fsh-instance-prefix:${input.fshInstanceName}`);
    }
    if (fshFileLower && fshFileLower.includes(entry.templatePath.replace('twig/templates/', '').replace('.fsh.twig', ''))) {
      score += 30;
      reasons.push(`fsh-file-hint:${input.fshFile}`);
    }
    if (resourceType && entry.resourceTypes.includes(resourceType)) {
      score += entry.role === 'policy' ? 5 : 25;
      reasons.push(`resource-type:${resourceType}`);
    }
    if (normalizedPath && (score > 0 || !resourceType)) {
      const pathMatch = entry.pathHints.find(hint => {
        const [, field] = hint.split('.');
        return normalizedPath === hint || normalizedPath.startsWith(`${hint}.`) || normalizedPath.startsWith(`${hint}[`)
          || (field && normalizedPath.includes(`.${field}`));
      });
      if (pathMatch) {
        score += 20;
        reasons.push(`path-hint:${pathMatch}`);
      }
    }
    if (score > 0 && artifact && entry.artifacts.includes(artifact)) {
      score += 15;
      reasons.push(`artifact:${artifact}`);
    }
    if (score > 0) scored.push({ entry, score, reasons });
  }

  if (!scored.length) return undefined;
  scored.sort((a, b) => b.score - a.score || a.entry.templatePath.localeCompare(b.entry.templatePath));
  const top = scored.slice(0, Math.max(1, maxTemplates));
  return {
    confidence: 'candidate',
    origin: 'public-source',
    rootCauseConfirmed: false,
    templates: top.map(item => item.entry.templatePath),
    getters: [...new Set(top.flatMap(item => item.entry.getters))].sort(),
    sections: [...new Set(top.flatMap(item => item.entry.sections))].sort(),
    matchReasons: [...new Set(top.flatMap(item => item.reasons))],
  };
}
