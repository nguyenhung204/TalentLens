-- Create temporal database with interview as owner
CREATE DATABASE temporal OWNER interview;

-- Grant the interview role CREATEDB permission to allow schema creation
ALTER ROLE interview CREATEDB;


