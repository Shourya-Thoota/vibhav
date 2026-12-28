-- This deletes every Study subject, saved set, note, review answer and learning profile: export them before removal. Uploaded files stay.
DROP TABLE "study_profiles";
DROP TABLE "study_materials";
DROP TABLE "study_answers";
DROP TABLE "study_progress";
DROP TABLE "study_entries";
DROP TABLE "study_sets";
DROP TABLE "study_subjects";
