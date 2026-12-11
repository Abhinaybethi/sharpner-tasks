pipeline {
  agent any

  tools {
    // Must match the NodeJS tool configured in Jenkins (see docs/JENKINS_CI_CD.md).
    nodejs 'nodejs-22'
  }

  options {
    disableConcurrentBuilds()
    buildDiscarder(logRotator(numToKeepStr: '10'))
    timeout(time: 30, unit: 'MINUTES')
    skipDefaultCheckout()
  }

  triggers {
    // Poll master periodically; deployments still wait for all tests to pass.
    pollSCM('H/5 * * * *')
  }

  parameters {
    booleanParam(
      name: 'DEPLOY',
      defaultValue: true,
      description: 'Deploy the tested commit to EC2 after all CI stages pass. Set false for a CI-only build.'
    )
  }

  environment {
    CI = 'true'
    NODE_ENV = 'test'

    // The focused tests only use the isolated local test database. The
    // username and password come from the Jenkins credential below.
    TEST_DB_HOST = '127.0.0.1'
    TEST_DB_PORT = '3306'
    TEST_DB_NAME = 'expense_tracker_test'

    EC2_HOST = 'ec2-32-237-82-134.ap-southeast-2.compute.amazonaws.com'
    EC2_USER = 'ubuntu'
    EC2_APP_DIR = '/home/ubuntu/sharpner-tasks'
    PM2_APP_NAME = 'expense-tracker'
    HEALTH_URL = 'https://expense-tracker-ab2026.duckdns.org/login'

    // Pre-provisioned with ssh-keyscan and verified against the AWS console.
    // StrictHostKeyChecking must stay "yes"; never disable it.
    KNOWN_HOSTS_FILE = 'C:\\ProgramData\\Jenkins\\.ssh\\known_hosts'
  }

  stages {
    stage('Checkout exact commit') {
      steps {
        checkout scm
        script {
          env.TESTED_COMMIT = bat(
            script: '@git rev-parse HEAD',
            returnStdout: true
          ).trim()

          if (!(env.TESTED_COMMIT ==~ /^[0-9a-f]{40}$/)) {
            error "Checked-out commit '${env.TESTED_COMMIT}' is not a valid 40-character lowercase SHA."
          }

          if (env.GIT_COMMIT && env.TESTED_COMMIT != env.GIT_COMMIT) {
            error "Checked-out commit ${env.TESTED_COMMIT} does not match build commit ${env.GIT_COMMIT}."
          }

          echo "Testing commit ${env.TESTED_COMMIT}"
        }
      }
    }

    stage('Validate Node.js 22') {
      steps {
        bat 'node --version'
        bat 'node scripts\\ci\\validate-node-version.js'
      }
    }

    stage('Install dependencies') {
      steps {
        bat 'npm ci --no-audit --no-fund'
      }
    }

    stage('Focused tests') {
      steps {
        withCredentials([
          usernamePassword(
            credentialsId: 'expense-tracker-test-db',
            usernameVariable: 'TEST_DB_USER',
            passwordVariable: 'TEST_DB_PASSWORD'
          )
        ]) {
          bat 'node scripts\\ci\\run-focused-tests.js'
        }
      }
    }

    stage('Deploy to EC2') {
      when {
        expression { params.DEPLOY }
      }
      steps {
        // Serialises deployments across builds and jobs on this Jenkins host.
        lock(resource: 'expense-tracker-ec2-deploy') {
          withCredentials([
            sshUserPrivateKey(
              credentialsId: 'expense-tracker-ec2-ssh',
              keyFileVariable: 'SSH_KEY_FILE'
            )
          ]) {
            bat '''
              @echo off
              setlocal
              if not exist scripts\\deploy\\remote-deploy.sh (
                echo Missing scripts\\deploy\\remote-deploy.sh
                exit /b 1
              )
              for /f "delims=" %%u in ('whoami') do icacls "%SSH_KEY_FILE%" /inheritance:r /grant:r "%%u:R" >NUL
              ssh-keygen -y -P "" -f "%SSH_KEY_FILE%" >NUL
              type scripts\\deploy\\remote-deploy.sh | ssh -i "%SSH_KEY_FILE%" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="%KNOWN_HOSTS_FILE%" %EC2_USER%@%EC2_HOST% "bash -s -- %TESTED_COMMIT% %EC2_APP_DIR% %PM2_APP_NAME% %HEALTH_URL%"
            '''
          }
        }
      }
    }
  }

  post {
    always {
      echo "Pipeline finished for commit ${env.TESTED_COMMIT ?: 'unknown'} (DEPLOY=${params.DEPLOY})."
    }
  }
}
