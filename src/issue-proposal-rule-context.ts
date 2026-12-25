/** Review guidance is not a replacement for the applicable profile or terminology authority. */
const contexts: Readonly<Record<string, string>> = {
  'dom-6': 'FHIR-Basisregel dom-6 betrifft ein menschenlesbares Narrativ (DomainResource.text). Sie ist eine SHOULD-/Best-Practice-Regel, keine DOM-, Code- oder Terminologieprüfung. Bei Bundle.entry.resource betrifft sie eingebettete DomainResources, nicht das Bundle selbst. Bei unvollständiger Zuordnung zuerst die betroffene Unterressource klären. Nicht pauschal als ungültige Ressource bezeichnen.',
  'metadata-missing-meta': 'Meta fehlt. Resource.meta ist in FHIR R4 grundsätzlich optional; Profil und Nutzungskontext können Anforderungen ergänzen. Optionale Metadaten nicht pauschal als Datenfehler bewerten. Quellserver-Metadaten und Generatorverantwortung getrennt prüfen.',
  'best-practice-diagreport-issued': 'Best-Practice-Hinweis zu DiagnosticReport.issued (Ausgabezeitpunkt). issued und effective[x] haben unterschiedliche Bedeutung. Profil und beabsichtigte Verwendung prüfen; kein automatisch bestätigter Konformitätsfehler.',
  'profile-slice-open-unmatched': 'Ein Eintrag wurde keiner benannten Slice zugeordnet. Bei offenem Slicing kann das zulässig sein; der Hinweis beweist keinen Datenfehler. Tatsächliche Slicing-Regel prüfen, bevor eine Daten- oder Profiländerung vorgeschlagen wird.',
  'profile-not-resolved': 'Eine Profildefinition wurde nicht aufgelöst. Das bedeutet unvollständige Profilprüfung, nicht nachgewiesene Profilverletzung. Canonical, exakte Paketversion und Abhängigkeiten klären.',
  'terminology-binding-unverified': 'Die ValueSet-/Binding-Prüfung ist nicht verifiziert. Ein nicht verifizierter Code ist nicht automatisch ungültig. Das ValueSet ergibt sich aus dem anwendbaren Profil und muss nicht im Daten-Bundle stehen. Exaktes ValueSet, Edition, Binding-Kontext und zuständige Terminologieautorität prüfen; fehlenden Nachweis nicht durch manuelle Statusänderung ersetzen.',
  'terminology-codesystem-unverified': 'Die CodeSystem-Prüfung ist nicht verifiziert. Codeexistenz und gegebenenfalls Display bleiben ungeklärt. CodeSystem-Edition und zuständige Autorität nachweisen; keine Codekorrektur oder manuelle Verifiziert-Markierung aus diesem Status ableiten.',
};

export function issueProposalRuleContext(codes: string[]): string[] {
  return [...new Set(codes.flatMap(code => Object.hasOwn(contexts, code) ? [contexts[code]] : []))];
}
