-- A restore is first loaded into documentdb_restore, checked, and then switched with the live tables in one step.
-- The app's database user therefore needs rights on databases named documentdb_<something>, and on nothing else.
GRANT ALL PRIVILEGES ON `documentdb\_%`.* TO 'synapsas'@'%';
